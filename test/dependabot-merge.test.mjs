// Runs dependabot-merge.yml's merge step — the real script, read out of the
// workflow — against a fake `gh`, and asserts what it merges and what it leaves.
//
// Every repo in the family calls the workflow, so a slip in this shell is a
// family-wide change in what lands unreviewed. test/workflows.test.mjs
// proves the file's shape (inputs declared, references resolve); this proves its
// DECISIONS, the part only a run could show — and a real run needs a live
// Dependabot PR, which no session can conjure on demand.
//
// What is held, and why it matters (FAM-4 of the family security audit): a
// minor/patch bump of a direct PRODUCTION dependency is left open for a session,
// because a merge to main deploys it into the functions that hold every key and
// the suites fake the network, so a green run says nothing about what the release
// does. Development dependencies still merge on green, unless the group's
// lockfile also moves a package production installs (2026-12-25).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WF = parse(readFileSync(join(ROOT, '.github', 'workflows', 'dependabot-merge.yml'), 'utf8'));
const STEP = WF.jobs.merge.steps.find((s) => /Merge the green Dependabot PR/.test(s.name));
const SCRIPT = STEP.run;
const SHA = 'a'.repeat(40);
const MERGE_BASE = 'b'.repeat(40);

// The fake answers the reads the script makes and logs the one write.
// `gh pr list … --jq '.[0]'` prints the PR object; `gh pr view … --json
// commits --jq …` prints the joined commit bodies; `gh pr merge` is recorded,
// refused $FAKE_TRANSIENT times with GitHub's own words for a base that moved
// (Weather #185's job log, 2026-12-01) and then answered $FAKE_MERGE_EXIT,
// with $FAKE_REFUSAL when a case needs another of GitHub's refusals.
// `gh api` is recorded too: the compare endpoint prints the merge base, and
// the contents endpoint serves $FAKE_LOCKS/<ref>, or fails with
// $FAKE_LOCKS/<ref>.err, or answers GitHub's 404 as gh prints it.
const FAKE_GH = `#!/usr/bin/env bash
case "$1 $2" in
  "pr list") printf '%s\\n' "$FAKE_PR" ;;
  "pr view") printf '%s\\n' "$FAKE_COMMIT_BODIES" ;;
  "pr merge")
    echo "merge $*" >> "$FAKE_LOG"
    if [ "$(wc -l < "$FAKE_LOG")" -le "\${FAKE_TRANSIENT:-0}" ]; then
      echo 'GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)' >&2; exit 1
    fi
    if [ "\${FAKE_MERGE_EXIT:-0}" != 0 ]; then echo "\${FAKE_REFUSAL:-GraphQL: Pull request is not mergeable: the base branch policy prohibits the merge. (mergePullRequest)}" >&2; fi
    exit "\${FAKE_MERGE_EXIT:-0}" ;;
  api*)
    url=''; accept=''
    for a in "$@"; do case "$a" in repos/*) url="$a" ;; Accept:*) accept="$a" ;; esac; done
    echo "$url" >> "$FAKE_API_LOG"
    case "$url" in
      */compare/*) printf '%s\\n' "$FAKE_MERGE_BASE"; exit "\${FAKE_COMPARE_EXIT:-0}" ;;
      */contents/package-lock.json?ref=*)
        # Without the raw media type GitHub answers base64 in JSON, and
        # nothing at all over 1 MB.
        [ "$accept" = 'Accept: application/vnd.github.raw+json' ] || { echo "fake gh: not raw: $accept" >&2; exit 65; }
        f="$FAKE_LOCKS/\${url##*ref=}"
        if [ -f "$f.err" ]; then echo '{"message":"not the file"}'; cat "$f.err" >&2; exit 1; fi
        if [ -f "$f" ]; then cat "$f"; exit 0; fi
        echo '{"message":"Not Found","status":"404"}'; echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
      *) echo "fake gh: unexpected api: $url" >&2; exit 64 ;;
    esac ;;
  *) echo "fake gh: unexpected: $*" >&2; exit 64 ;;
esac
`;

// Lockfile entries, in package-lock.json's own shape.
const entry = (version, extra = {}) => ({
  version, resolved: `https://registry.npmjs.org/x/-/x-${version}.tgz`, integrity: `sha512-${version}`, license: 'MIT', ...extra,
});
const dev = (version) => entry(version, { dev: true });
const lock = (entries) => JSON.stringify({ name: 'example', lockfileVersion: 3, requires: true, packages: { '': { version: '1.0.0' }, ...entries } });
const LOCK = lock({ 'node_modules/tldts-core': entry('7.6.7'), 'node_modules/jsdom': dev('30.1.0') });

// Dependabot's commit metadata. A grouped version update carries a
// `dependency-group:` per dependency; an ungrouped PR (a security update, in a
// family that groups every minor/patch version update) carries none.
const metaIn = (group, ...deps) => [
  group ? `Bumps the ${group} group with some updates.` : 'Bumps a dependency.',
  '',
  '---',
  'updated-dependencies:',
  ...deps.flatMap(([name, type, update = 'version-update:semver-patch']) => [
    `- dependency-name: ${name}`,
    '  dependency-version: 1.2.4',
    `  dependency-type: ${type}`,
    `  update-type: ${update}`,
    ...(group ? [`  dependency-group: ${group}`] : []),
  ]),
  '...',
  '',
  'Signed-off-by: dependabot[bot] <support@github.com>',
].join('\n');
const meta = (...deps) => metaIn('minor-and-patch', ...deps);
const ungrouped = (...deps) => metaIn(null, ...deps);

function runStep({
  branch = 'dependabot/npm_and_yarn/minor-and-patch-1a2b3c',
  author = 'app/dependabot',
  title = 'Bump the minor-and-patch group with 2 updates',
  body = 'Updates `jsdom` from 30.1.0 to 30.1.1\nUpdates `@netlify/blobs` from 11.1.0 to 11.1.1',
  commits = meta(['jsdom', 'direct:development']),
  allowMajor = false,
  holdProduction = true,
  // package-lock.json at the merge base and at the head: the text, null for a
  // commit that has none, or { err } for a read that fails with that message.
  base = LOCK,
  head = LOCK,
  env: extra = {},
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dependabot-merge-'));
  try {
    const locks = join(dir, 'locks');
    mkdirSync(locks);
    for (const [ref, text] of [[MERGE_BASE, base], [SHA, head]]) {
      if (text && text.err) writeFileSync(join(locks, `${ref}.err`), `${text.err}\n`);
      else if (text !== null) writeFileSync(join(locks, ref), text);
    }
    const apiLog = join(dir, 'api-log');
    const gh = join(dir, 'gh');
    writeFileSync(gh, FAKE_GH);
    chmodSync(gh, 0o755);
    const log = join(dir, 'log');
    const summary = join(dir, 'summary');
    const output = join(dir, 'output');
    const r = spawnSync('bash', ['-c', SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GH_TOKEN: 'x',
        GITHUB_REPOSITORY: 'jsvolos63/example',
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_OUTPUT: output,
        HEAD_BRANCH: branch,
        HEAD_SHA: SHA,
        ALLOW_MAJOR: String(allowMajor),
        HOLD_PRODUCTION: String(holdProduction),
        FAKE_PR: JSON.stringify({ number: 77, author: { login: author }, headRefOid: SHA, baseRefName: 'main', title, body }),
        FAKE_COMMIT_BODIES: commits,
        FAKE_LOG: log,
        FAKE_API_LOG: apiLog,
        FAKE_LOCKS: locks,
        FAKE_MERGE_BASE: MERGE_BASE,
        // The step waits 5 s between attempts; nothing here needs it to.
        MERGE_RETRY_SECONDS: '0',
        ...extra,
      },
    });
    return {
      status: r.status,
      out: r.stdout + r.stderr,
      merged: existsSync(log) ? readFileSync(log, 'utf8') : '',
      asked: existsSync(apiLog) ? readFileSync(apiLog, 'utf8').split('\n').filter(Boolean) : [],
      summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '',
      output: existsSync(output) ? readFileSync(output, 'utf8') : '',
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the step under test is the real one, with the hold wired to its input', () => {
  assert.ok(STEP, 'merge step not found in dependabot-merge.yml');
  assert.equal(STEP.env.HOLD_PRODUCTION, '${{ inputs.hold-production }}');
  const input = WF.on.workflow_call.inputs['hold-production'];
  assert.equal(input.type, 'boolean');
  assert.equal(input.default, true, 'production dependencies must be held unless a caller opts out');
});

test('a minor/patch bump of development dependencies only is merged, bound to the validated SHA', () => {
  const r = runStep({ commits: meta(['jsdom', 'direct:development'], ['vitest', 'direct:development']) });
  assert.equal(r.status, 0, r.out);
  assert.match(r.merged, /merge pr merge --squash --delete-branch --match-head-commit a{40} /);
  assert.match(r.merged, / 77$/m);
  assert.equal(r.summary, '');
});

test('a grouped update carrying ONE direct production dependency is held whole, and says which', () => {
  const r = runStep({
    commits: meta(['"@netlify/blobs"', 'direct:production'], ['jsdom', 'direct:development']),
  });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.merged, '', 'a production bump must not merge on green CI alone');
  assert.match(r.out, /PR #77 bumps a production dependency \(@netlify\/blobs\)/);
  assert.match(r.summary, /held: production dependency/);
  assert.match(r.summary, /@netlify\/blobs/);
});

test('every production dependency in the group is named', () => {
  const r = runStep({
    commits: meta(['cheerio', 'direct:production'], ['jsdom', 'direct:development'], ['yahoo-finance2', 'direct:production']),
  });
  assert.equal(r.merged, '');
  assert.match(r.out, /\(cheerio,yahoo-finance2\)/);
});

test('an indirect (lockfile-only) bump is merged — the metadata cannot place it under production', () => {
  const r = runStep({
    title: 'Bump brace-expansion from 1.1.18 to 1.1.21',
    body: 'Bumps [brace-expansion](https://example.invalid) from 1.1.18 to 1.1.21.',
    commits: ungrouped(['brace-expansion', 'indirect']),
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.merged, /--match-head-commit/);
});

test('an npm PR with no readable Dependabot metadata is held, as an unreadable body is', () => {
  const r = runStep({ commits: 'Bump things\n\nno metadata block here' });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.merged, '');
  assert.match(r.out, /no readable Dependabot metadata/);
});

test('hold-production: false restores merging a production minor/patch bump', () => {
  const r = runStep({ holdProduction: false, commits: meta(['"@netlify/blobs"', 'direct:production']) });
  assert.equal(r.status, 0, r.out);
  assert.match(r.merged, /--match-head-commit/);
});

test('a GitHub Actions bump is not npm and is not held, whatever its dependency-type says', () => {
  // Dependabot labels an action `direct:production`; it deploys nothing.
  const r = runStep({
    branch: 'dependabot/github_actions/peter-evans/create-pull-request-8.1.2',
    title: 'Bump peter-evans/create-pull-request from 8.1.1 to 8.1.2',
    body: 'Bumps [peter-evans/create-pull-request](https://example.invalid) from 8.1.1 to 8.1.2.',
    commits: meta(['peter-evans/create-pull-request', 'direct:production']),
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.merged, /--match-head-commit/);
});

test('a major is still left open before the production question is asked', () => {
  const r = runStep({
    title: 'Bump jsdom from 30.1.1 to 31.0.0',
    body: 'Bumps [jsdom](https://example.invalid) from 30.1.1 to 31.0.0.',
    commits: meta(['jsdom', 'direct:development', 'version-update:semver-major']),
  });
  assert.equal(r.merged, '');
  assert.match(r.out, /carries a major bump/);
});

test("a person's PR on a Dependabot-named branch is left alone", () => {
  const r = runStep({ author: 'someone' });
  assert.equal(r.merged, '');
  assert.match(r.out, /not Dependabot — leaving it/);
});

test('an UNGROUPED production bump is a security update and merges on green', () => {
  // The family groups every minor/patch version update, so Dependabot opens a
  // production dependency's minor/patch outside a group only for an advisory —
  // and a published fix should not wait on a session (John's News's rule too).
  const r = runStep({
    title: 'Bump imapflow from 2.0.7 to 2.0.8',
    body: 'Bumps [imapflow](https://example.invalid) from 2.0.7 to 2.0.8.',
    commits: ungrouped(['imapflow', 'direct:production']),
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /outside any group — a security update/);
  assert.match(r.merged, /--match-head-commit/);
});

test('a production-only GROUP (a repo that splits its groups by type) is held', () => {
  const r = runStep({
    title: 'Bump the runtime group with 2 updates',
    commits: metaIn('runtime', ['imapflow', 'direct:production'], ['dotenv', 'direct:production']),
  });
  assert.equal(r.merged, '');
  assert.match(r.out, /\(dotenv,imapflow\)/);
});

test('a held major RETARGETED as a patch after a manual upgrade is still held', () => {
  // Surf-Tracker #291, 2026-10-07: the ungrouped @netlify/blobs 8 → 11 major
  // was held; a session landed 11.1.1 by hand; Dependabot rebased the same PR
  // into "from 11.1.1 to 11.1.2" with its metadata still semver-major, and the
  // title-only major check plus the ungrouped = security-update rule merged
  // a production version update no session had read.
  const r = runStep({
    branch: 'dependabot/npm_and_yarn/netlify/blobs-11.1.1',
    title: 'Bump @netlify/blobs from 11.1.1 to 11.1.2',
    body: 'Bumps [@netlify/blobs](https://example.invalid) from 11.1.1 to 11.1.2.',
    commits: ungrouped(['"@netlify/blobs"', 'direct:production', 'version-update:semver-major']),
  });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.merged, '', 'a retargeted major must not merge as a security update');
  assert.match(r.out, /carries a major bump/);
});

test('allow-major: true still merges a retargeted development major on green', () => {
  const r = runStep({
    allowMajor: true,
    branch: 'dependabot/npm_and_yarn/jsdom-31.0.0',
    title: 'Bump jsdom from 31.0.0 to 31.0.1',
    body: 'Bumps [jsdom](https://example.invalid) from 31.0.0 to 31.0.1.',
    commits: ungrouped(['jsdom', 'direct:development', 'version-update:semver-major']),
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.merged, /--match-head-commit/);
});

// ---------- a development group whose lockfile moves production ----------
//
// The metadata names the packages Dependabot set out to bump; one lockfile
// serves both trees. Three of the 54 development groups the family had merged
// by 2026-12-25 moved a production entry, and nobody had read what moved.

const REPO = 'repos/jsvolos63/example';
const LOCK_READS = [
  `${REPO}/compare/main...${SHA}?per_page=1`,
  `${REPO}/contents/package-lock.json?ref=${MERGE_BASE}`,
  `${REPO}/contents/package-lock.json?ref=${SHA}`,
];
// market-monitor #519 (2026-12): its real metadata, and the entries of its
// real lockfiles that tell the story. tldts-core carries no `dev` flag.
const MM_519 = {
  title: 'Bump the minor-and-patch group with 5 updates',
  body: 'Updates `@lhci/cli` from 0.17.0 to 0.18.0\nUpdates `eslint` from 10.15.0 to 10.17.0\nUpdates `globals` from 17.14.0 to 17.15.0',
  commits: meta(
    ['"@lhci/cli"', 'direct:development', 'version-update:semver-minor'], ['"@playwright/test"', 'direct:development', 'version-update:semver-minor'],
    ['eslint', 'direct:development', 'version-update:semver-minor'], ['globals', 'direct:development', 'version-update:semver-minor'],
    ['vitest', 'direct:development'],
  ),
  base: lock({ 'node_modules/globals': dev('17.14.0'), 'node_modules/tldts-core': entry('7.6.7') }),
  head: lock({ 'node_modules/globals': dev('17.15.0'), 'node_modules/tldts-core': entry('7.6.9') }),
};

test('a development group whose lockfile moves a production entry is held, and says which (market-monitor #519)', () => {
  const r = runStep(MM_519);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.merged, '', 'a production package moved, so green CI alone must not merge it');
  assert.equal(r.output, 'held=transitive-production\nnumber=77\nmoved=tldts-core 7.6.7 -> 7.6.9\n');
  assert.match(r.out, /PR #77 bumps development dependencies only, but its lockfile moves production packages \(tldts-core 7\.6\.7 -> 7\.6\.9\)/);
  assert.match(r.summary, /### Dependabot PR #77 held: it moves production packages/);
  assert.match(r.summary, /^- `tldts-core 7\.6\.7 -> 7\.6\.9`$/m);
  assert.doesNotMatch(r.summary, /globals/, 'a development entry is not the reason');
  // At the merge base the compare endpoint names, never at main as it is now.
  assert.deepEqual(r.asked, LOCK_READS);
});

test('a development group that moves only development entries still merges on green, at any lockfile size', () => {
  // Over 1 MB: the contents endpoint's JSON form stops serving a file there.
  const many = (v) => Object.fromEntries(Array.from({ length: 7000 }, (_, i) => [`node_modules/pkg-${i}`, dev(`${v}.0.${i}`)]));
  const base = lock({ ...many(1), 'node_modules/tldts-core': entry('7.6.7') });
  const head = lock({ ...many(2), 'node_modules/tldts-core': entry('7.6.7') }).replace('"version":"1.0.0"', '"version":"1.0.1"');
  assert.ok(base.length > 1 << 20, `${base.length} bytes`);
  const r = runStep({ base, head });
  assert.equal(r.status, 0, r.out);
  assert.match(r.merged, /--match-head-commit/);
  assert.equal(r.output, '');
  assert.deepEqual(r.asked, LOCK_READS);
});

test('an UNGROUPED update that moves production entries is a security update and still merges', () => {
  const moved = { base: LOCK, head: lock({ 'node_modules/tldts-core': entry('7.6.9'), 'node_modules/jsdom': dev('30.1.0') }) };
  for (const [name, type] of [['brace-expansion', 'indirect'], ['jsdom', 'direct:development'], ['imapflow', 'direct:production']]) {
    const r = runStep({
      ...moved, title: `Bump ${name} from 1.1.18 to 1.1.21`, body: `Bumps [${name}](https://example.invalid) from 1.1.18 to 1.1.21.`,
      commits: ungrouped([name, type]),
    });
    assert.equal(r.status, 0, r.out);
    assert.match(r.merged, /--match-head-commit/, `${type} was held`);
    assert.deepEqual(r.asked, [], 'and its lockfile is nobody\'s question');
  }
  // The question is for a group that is development through and through: one
  // that also carries an `indirect` bump is judged as it was before.
  const mixed = runStep({ ...moved, commits: meta(['jsdom', 'direct:development'], ['brace-expansion', 'indirect']) });
  assert.match(mixed.merged, /--match-head-commit/);
  assert.deepEqual(mixed.asked, []);
});

test('hold-production: false asks nothing about the lockfile', () => {
  const r = runStep({ ...MM_519, holdProduction: false });
  assert.equal(r.status, 0, r.out);
  assert.match(r.merged, /--match-head-commit/);
  assert.deepEqual(r.asked, []);
});

test('a repo with no lockfile has nothing to compare and merges; one that gains or loses it does not', () => {
  const none = runStep({ base: null, head: null });
  assert.equal(none.status, 0, none.out);
  assert.match(none.merged, /--match-head-commit/);
  const gained = runStep({ base: null });
  assert.equal(gained.merged, '');
  assert.match(gained.output, /^moved=tldts-core 7\.6\.7 added$/m);
  const lost = runStep({ head: null });
  assert.equal(lost.merged, '');
  assert.match(lost.output, /^moved=tldts-core 7\.6\.7 removed$/m);
});

test('every way a production entry can move is one: added, removed, crossed, or the same version from another tarball', () => {
  const at = (e) => lock(e ? { 'node_modules/a/node_modules/@scope/x': e } : {});
  const cases = [
    [entry('1.0.0'), entry('1.0.1'), '@scope/x 1.0.0 -> 1.0.1'],
    [null, entry('1.0.0'), '@scope/x 1.0.0 added'],
    [entry('1.0.0'), null, '@scope/x 1.0.0 removed'],
    [dev('1.0.0'), entry('1.0.0'), '@scope/x 1.0.0 -> 1.0.0, now production'],
    [entry('1.0.0'), dev('1.0.0'), '@scope/x 1.0.0 -> 1.0.0, now development only'],
    [entry('1.0.0'), entry('1.0.0', { integrity: 'sha512-other' }), '@scope/x 1.0.0, same version from another tarball'],
    [entry('1.0.0'), entry('1.0.0', { resolved: 'https://elsewhere.invalid/x.tgz' }), '@scope/x 1.0.0, same version from another tarball'],
    // Installed by production too, so `devOptional` is not `dev`.
    [entry('1.0.0', { devOptional: true }), entry('1.0.1', { devOptional: true }), '@scope/x 1.0.0 -> 1.0.1'],
  ];
  for (const [was, is, want] of cases) {
    const r = runStep({ base: at(was), head: at(is) });
    assert.equal(r.status, 0, r.out);
    assert.equal(r.merged, '', want);
    assert.equal(r.output, `held=transitive-production\nnumber=77\nmoved=${want}\n`);
  }
  // A field nothing installs from is not a move.
  const same = runStep({ base: at(entry('1.0.0')), head: at(entry('1.0.0', { license: 'ISC', engines: { node: '>=22' } })) });
  assert.match(same.merged, /--match-head-commit/);
});

test('a lockfile that cannot be read never merges and is never "held": the run goes red and says why', () => {
  const cases = [
    [{ env: { FAKE_COMPARE_EXIT: '1' } }, /the compare request failed/],
    [{ env: { FAKE_MERGE_BASE: 'null' } }, /names no merge base/],
    [{ base: { err: 'gh: Bad Gateway (HTTP 502)' } }, /reading it at bbbbbbb failed/],
    [{ head: { err: 'gh: Server Error (HTTP 500)' } }, /reading it at aaaaaaa failed/],
    // GitHub's other 404: the commit is unknown, which is not "no lockfile".
    [{ base: { err: `gh: No commit found for the ref ${MERGE_BASE} (HTTP 404)` }, head: null }, /reading it at bbbbbbb failed/],
    [{ head: '{"packages": {' }, /not a lockfile this step can parse/],
    [{ head: '' }, /not a lockfile this step can parse/],
    [{ base: `${LOCK}\n${LOCK}` }, /not a lockfile this step can parse/],
    [{ base: '{"lockfileVersion":1,"dependencies":{}}', head: '{"lockfileVersion":1,"dependencies":{}}' }, /not a lockfile this step can parse/],
    [{ head: '{"packages":{"node_modules/x":"1.0.0"}}' }, /not a lockfile this step can parse/],
  ];
  for (const [opts, why] of cases) {
    const r = runStep(opts);
    assert.equal(r.status, 1, `${why}: ${r.out}`);
    assert.equal(r.merged, '', String(why));
    assert.equal(r.output, '', 'could-not-read is not a hold');
    assert.match(r.out, /^::error::Could not compare package-lock\.json for Dependabot PR #77: .*re-run this job/m);
    assert.match(r.out, why);
  }
  assert.match(runStep({ base: { err: 'gh: Bad Gateway (HTTP 502)' } }).out, /gh: Bad Gateway/, "gh's own message reaches the log");
});

test('nothing in the lockfile but a plain name and version reaches the log, the summary or the digest, and the list is capped', () => {
  const evil = '::error::pwned\n`@everyone`$(touch pwned)';
  const r = runStep({
    base: lock({ 'node_modules/ok': entry('1.0.0') }),
    head: lock({ 'node_modules/ok': entry(evil), [`node_modules/${evil}`]: entry('2.0.0') }),
  });
  assert.equal(r.merged, '');
  assert.equal(r.output, 'held=transitive-production\nnumber=77\nmoved=an entry with an unusual name 2.0.0 added; ok 1.0.0 -> (no plain version)\n');
  for (const [where, text] of Object.entries({ log: r.out, summary: r.summary })) assert.doesNotMatch(text, /pwned|everyone/, where);
  const many = (v) => lock(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`node_modules/p${String(i).padStart(2, '0')}`, entry(v)])));
  const capped = runStep({ base: many('1.0.0'), head: many('1.0.1') });
  const list = /^moved=(.*)$/m.exec(capped.output)[1].split('; ');
  assert.equal(list.length, 21);
  assert.equal(list.at(-1), '(5 more not listed)');
  assert.equal(capped.summary.match(/^- `/gm).length, 21);
});

// ---------- a merge that collides with another ----------
//
// Weather #185, pwa-kit #66 and availability #17 (2026-12-01): Dependabot's
// PRs go green seconds apart, two merges collide, and GitHub refuses the
// second with "Base branch was modified. Review and try the merge again."

test('a merge refused because the base moved is tried again, every time bound to the validated SHA', () => {
  const r = runStep({ env: { FAKE_TRANSIENT: '1', IDENTITY: 'app' } });
  assert.equal(r.status, 0, r.out);
  const tries = r.merged.trim().split('\n');
  assert.equal(tries.length, 2);
  for (const t of tries) assert.match(t, /merge pr merge --squash --delete-branch --match-head-commit a{40} --repo jsvolos63\/example 77$/);
  assert.match(r.out, /GraphQL: Base branch was modified/, "gh's own message reaches the log");
  assert.match(r.out, /attempt 1 of 4/);
  assert.match(r.out, /^Merged Dependabot PR #77\nMerged as the family App\.$/m);
  assert.doesNotMatch(r.out, /::error::/);
});

test('four collisions in a row red the run after exactly four attempts', () => {
  const r = runStep({ env: { FAKE_TRANSIENT: '99', IDENTITY: 'app' } });
  assert.equal(r.status, 1);
  assert.equal(r.merged.trim().split('\n').length, 4);
  assert.match(r.out, /::error::The merge of Dependabot PR #77 was refused 4 times because the base branch kept moving/);
  assert.doesNotMatch(r.out, /^Merged/m);
  assert.doesNotMatch(r.out, /branch protection or ruleset/, 'the wrong diagnosis is what stranded the three');
});

test('any other refusal fails at the first attempt, with its message', () => {
  for (const identity of ['app', 'default']) {
    const r = runStep({ env: { FAKE_MERGE_EXIT: '1', IDENTITY: identity } });
    assert.equal(r.status, 1);
    assert.equal(r.merged.trim().split('\n').length, 1);
    assert.match(r.out, /GraphQL: Pull request is not mergeable/, "gh's own message reaches the log");
    assert.match(r.out, identity === 'app' ? /::error::The family App's merge/ : /::error::.*no family App secrets/);
  }
  // A collision first and a real refusal second: the second is final.
  const r = runStep({ env: { FAKE_TRANSIENT: '1', FAKE_MERGE_EXIT: '1', IDENTITY: 'app' } });
  assert.equal(r.status, 1);
  assert.equal(r.merged.trim().split('\n').length, 2);
  assert.match(r.out, /::error::The family App's merge/);
});

test('a HEAD that moved is not a base that moved: that refusal is final too', () => {
  // The nearest sentence to the one that is retried, and the one
  // --match-head-commit exists for: every further attempt would be refused.
  const r = runStep({ env: { FAKE_MERGE_EXIT: '1', FAKE_REFUSAL: 'GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)', IDENTITY: 'app' } });
  assert.equal(r.status, 1);
  assert.equal(r.merged.trim().split('\n').length, 1);
  assert.match(r.out, /GraphQL: Head branch was modified/);
  assert.doesNotMatch(r.out, /base branch kept moving|trying again/);
});

test('the pause between attempts is 5 s unless the suite says otherwise', () => {
  assert.match(SCRIPT, /sleep "\$\{MERGE_RETRY_SECONDS:-5\}"/);
  assert.ok(!('MERGE_RETRY_SECONDS' in STEP.env));
});

// ---------- why a PR was held, for the digest step ----------

test('the merge step records why it held a PR, and records nothing when it merges', () => {
  const prod = runStep({ commits: meta(['"@netlify/blobs"', 'direct:production'], ['jsdom', 'direct:development']) });
  assert.equal(prod.output, 'held=production\nnumber=77\n');
  const major = runStep({ title: 'Bump x from 1.0.0 to 2.0.0', body: 'Bumps x from 1.0.0 to 2.0.0.', commits: ungrouped(['x', 'direct:development']) });
  assert.equal(major.output, 'held=major\nnumber=77\n');
  const unreadable = runStep({ commits: 'no metadata at all' });
  assert.equal(unreadable.output, 'held=unreadable\nnumber=77\n');
  const merged = runStep({ commits: meta(['jsdom', 'direct:development']) });
  assert.match(merged.merged, /--match-head-commit/);
  assert.equal(merged.output, '', 'a merged PR gets no digest');
});

// ---------- the review digest on a held PR ----------

const DIGEST = WF.jobs.merge.steps.find((s) => /review digest/.test(s.name || ''));

// gh answers `pr view` with $FAKE_PR_VIEW and records `pr comment` bodies;
// npm answers `npm view <spec> …` from the JSON map in $FAKE_NPM (a spec it
// lacks exits 1, like a registry miss) and logs every spec it was asked for.
const DIGEST_GH = `#!/usr/bin/env bash
case "$1 $2" in
  "pr view") printf '%s\\n' "$FAKE_PR_VIEW" ;;
  "pr comment") { echo "--- comment $3"; cat; } >> "$FAKE_LOG" ;;
  *) echo "fake gh: unexpected: $*" >&2; exit 64 ;;
esac
`;
const DIGEST_NPM = `#!/usr/bin/env node
const spec = process.argv[3];
require('fs').appendFileSync(process.env.FAKE_NPM_LOG, spec + '\\n');
const map = JSON.parse(process.env.FAKE_NPM || '{}');
if (!(spec in map)) process.exit(1);
process.stdout.write(JSON.stringify(map[spec]));
`;

const REG = {
  '@netlify/blobs@11.1.1': { version: '11.1.1', time: { '11.1.1': '2026-09-20T00:00:00.000Z' }, maintainers: ['netlify-bot <bot@example.invalid>'], scripts: {}, dependencies: { a: '^1.0.0', b: '^2.0.0' } },
  '@netlify/blobs@11.1.6': { version: '11.1.6', time: { '11.1.6': '2026-10-21T14:35:08.086Z' }, maintainers: ['netlify-bot <bot@example.invalid>', 'newcomer <new@example.invalid>'], scripts: { postinstall: 'node setup.js', test: 'vitest' }, dependencies: { a: '^1.1.0', c: '^3.0.0' } },
  'imapflow@2.1.2': { version: '2.1.2', time: { '2.9.1': '2026-10-22T16:19:21.770Z' }, maintainers: [{ name: 'andris', email: 'andris@example.invalid' }], scripts: { prepare: 'npm run build' }, dependencies: { libqp: '2.1.2' } },
  'imapflow@2.9.1': { version: '2.9.1', time: { '2.9.1': '2026-10-22T16:19:21.770Z' }, maintainers: [{ name: 'andris', email: 'andris@example.invalid' }], scripts: { prepare: 'npm run build' }, dependencies: { libqp: '3.0.1' } },
};

function runDigest({
  branch = 'dependabot/npm_and_yarn/runtime-1a2b3c',
  title = 'Bump the runtime group across 1 directory with 2 updates',
  body = 'Updates `@netlify/blobs` from 11.1.1 to 11.1.6\nUpdates `imapflow` from 2.1.2 to 2.9.1',
  comments = [],
  registry = REG,
  number = '77',
  moved = '',
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dependabot-digest-'));
  try {
    for (const [name, text] of [['gh', DIGEST_GH], ['npm', DIGEST_NPM]]) {
      writeFileSync(join(dir, name), text);
      chmodSync(join(dir, name), 0o755);
    }
    const log = join(dir, 'log');
    const npmLog = join(dir, 'npm-log');
    const r = spawnSync('bash', ['-c', DIGEST.run], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GH_TOKEN: 'x',
        GITHUB_REPOSITORY: 'jsvolos63/example',
        PR_NUMBER: number,
        HELD: moved ? 'transitive-production' : 'production',
        MOVED: moved,
        FAKE_PR_VIEW: JSON.stringify({ title, body, comments, headRefName: branch }),
        FAKE_NPM: JSON.stringify(registry),
        FAKE_LOG: log,
        FAKE_NPM_LOG: npmLog,
      },
    });
    return {
      status: r.status,
      out: r.stdout + r.stderr,
      comment: existsSync(log) ? readFileSync(log, 'utf8') : '',
      asked: existsSync(npmLog) ? readFileSync(npmLog, 'utf8').split('\n').filter(Boolean) : [],
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the digest step runs only on a held PR, never fails the run, and posts with the PR token', () => {
  assert.ok(DIGEST, 'digest step not found');
  assert.equal(DIGEST.if, "steps.merge.outputs.held != ''");
  assert.equal(DIGEST['continue-on-error'], true);
  assert.equal(DIGEST.env.PR_NUMBER, '${{ steps.merge.outputs.number }}');
  assert.equal(DIGEST.env.MOVED, '${{ steps.merge.outputs.moved }}');
  assert.ok(WF.jobs.merge.steps.indexOf(DIGEST) > WF.jobs.merge.steps.indexOf(STEP), 'it runs after the merge decision');
});

test('a held grouped update gets one comment with each package\'s registry facts', () => {
  const r = runDigest();
  assert.equal(r.status, 0, r.out);
  assert.match(r.comment, /^--- comment 77$/m);
  assert.match(r.comment, /<!-- jfs-dependabot-digest: @netlify\/blobs@11\.1\.6,imapflow@2\.9\.1 -->/);
  assert.match(r.comment, /- `@netlify\/blobs` `11\.1\.1` → `11\.1\.6` · https:\/\/www\.npmjs\.com\/package\/@netlify\/blobs\/v\/11\.1\.6/);
  assert.match(r.comment, /published 2026-10-21 \(\d+ days ago\)/);
  assert.match(r.comment, /⚠ install-time scripts: postinstall `node setup\.js` \(new or changed\)/);
  assert.match(r.comment, /⚠ maintainers changed: added `newcomer`; removed none/);
  assert.match(r.comment, /dependencies: added `c`; dropped `b`; 1 range\(s\) moved/);
  assert.match(r.comment, /- `imapflow` `2\.1\.2` → `2\.9\.1`[\s\S]*no install-time scripts[\s\S]*same maintainers/,
    'prepare is not an install-time script for a registry install');
  assert.doesNotMatch(r.comment, /example\.invalid/, 'no maintainer email reaches the comment');
  // Every @scope sits inside a code span or a URL, so nothing mentions a team.
  const prose = r.comment.replace(/`[^`]*`/g, '').replace(/https:\/\/\S+/g, '').replace(/<!--[\s\S]*?-->/, '');
  assert.doesNotMatch(prose, /@\w/);
  assert.deepEqual(r.asked.sort(), ['@netlify/blobs@11.1.1', '@netlify/blobs@11.1.6', 'imapflow@2.1.2', 'imapflow@2.9.1']);
});

test('a hold about the lockfile names the production entries that moved, each in a code span', () => {
  const r = runDigest({ moved: '@acemir/cssom 0.9.32 added; linkedom 0.18.13 -> 0.18.14; (5 more not listed)' });
  assert.equal(r.status, 0, r.out);
  assert.match(r.comment, /for this held update \(transitive-production\)/);
  assert.match(r.comment, /these \*\*production\*\* entries of `package-lock\.json` move with it:\n\n- `@acemir\/cssom 0\.9\.32 added`\n- `linkedom 0\.18\.13 -> 0\.18\.14`\n- `\(5 more not listed\)`\n/);
  assert.match(r.comment, /- `imapflow` `2\.1\.2` → `2\.9\.1`/, 'and still the registry facts of what it names');
  assert.doesNotMatch(runDigest().comment, /package-lock\.json/, 'a hold by name says nothing about the lockfile');
  // Held to the merge step's alphabet here too, whatever the output carried.
  assert.doesNotMatch(runDigest({ moved: 'x 1.0.0 added` @everyone <img src=x>' }).comment, /everyone|<img/);
});

test('the same versions are never digested twice; new versions are', () => {
  const first = runDigest();
  const marker = /<!-- jfs-dependabot-digest: [^>]* -->/.exec(first.comment)[0];
  const again = runDigest({ comments: [{ body: `${marker}\nolder digest` }] });
  assert.equal(again.status, 0, again.out);
  assert.equal(again.comment, '', 'a rebase of the same versions posts nothing');
  assert.match(again.out, /already posted/);
  const newer = runDigest({ comments: [{ body: '<!-- jfs-dependabot-digest: @netlify/blobs@11.1.5,imapflow@2.9.1 -->' }] });
  assert.match(newer.comment, /--- comment 77/, 'a new version set gets its own digest');
});

test('the same versions over another set of moved production entries are digested again', () => {
  // Dependabot re-resolves a held PR's lockfile without changing the versions
  // it names (FlightCheck #284: @fastify/busboy 3.2.6, then 3.2.7, under one
  // @netlify/blobs version), and the comment is what a reviewer reads.
  const posted = (moved) => [{ body: runDigest({ moved }).comment.replace(/^--- comment 77\n/, '') }];
  const first = 'tldts-core 7.6.7 -> 7.6.9';
  assert.equal(runDigest({ moved: first, comments: posted(first) }).comment, '', 'the same entries post nothing');
  const again = runDigest({ moved: `${first}; undici 8.0.0 -> 8.1.0`, comments: posted(first) });
  assert.match(again.comment, /^- `undici 8\.0\.0 -> 8\.1\.0`$/m);
  // The marker is an HTML comment, so nothing from the list may close it.
  for (const moved of [first, 'x --> 1.0.0 added']) assert.match(runDigest({ moved }).comment, /^--- comment 77\n<!-- jfs-dependabot-digest: [^<>]+ -->\n/);
});

test('a single-package update reads the name out of Dependabot\'s markdown link', () => {
  const r = runDigest({
    branch: 'dependabot/npm_and_yarn/netlify/blobs-11.1.6',
    title: 'Bump @netlify/blobs from 11.1.1 to 11.1.6',
    body: 'Bumps [@netlify/blobs](https://github.com/netlify/primitives/tree/HEAD/packages/blobs) from 11.1.1 to 11.1.6.',
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.comment, /jfs-dependabot-digest: @netlify\/blobs@11\.1\.6 -->/);
});

test('a registry miss still posts, saying what to check by hand', () => {
  const r = runDigest({ registry: {} });
  assert.equal(r.status, 0, r.out);
  assert.match(r.comment, /registry metadata unavailable: check it by hand/);
});

test('nothing but a validated name and version ever reaches npm, and no shell sees them', () => {
  const r = runDigest({
    title: 'Bump things',
    body: 'Updates `$(touch pwned)` from 1.0.0 to 1.0.1\nUpdates `x;id` from 1.0.0 to 1.0.1\nUpdates `ok-pkg` from 1.0.0 to latest',
  });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.asked, [], 'no invalid name or version was looked up');
  assert.equal(r.comment, '');
  assert.match(r.out, /no readable bumps/);
});

test('no digest for a non-npm update or a missing PR number', () => {
  assert.equal(runDigest({ branch: 'dependabot/github_actions/actions/checkout-5' }).comment, '');
  const none = runDigest({ number: '' });
  assert.equal(none.status, 0, none.out);
  assert.equal(none.comment, '');
});

// ------------------------------------------------------------ the family App
//
// Since 2026-11-02 GitHub refuses every merge the default token makes under
// the family branch protection. Where the repo holds the family GitHub App's
// two secrets the merge is made as the App, with the same token land-bot-pr
// mints. The private key can mint a token for every repo the App is
// installed on, so where it may appear and what the token may do are pinned.

const JOB = WF.jobs.merge;
const APP_CHECK = JOB.steps.find((s) => /half-configured family App/.test(s.name || ''));
const MINT = JOB.steps.find((s) => s.id === 'app');
const LAND = parse(readFileSync(join(ROOT, '.github', 'actions', 'land-bot-pr', 'action.yml'), 'utf8'));
const LAND_MINT = LAND.runs.steps.find((s) => s.id === 'app');

// The step conditions, evaluated as GitHub does for these shapes: the job env
// holds 'true' / 'false' strings, compared as strings.
const evalIf = (expr, env) => Function('env', `"use strict"; return (${expr.replace(/==/g, '===').replace(/!===/g, '!==').replace(/'([^']*)'/g, (_, v) => JSON.stringify(v))});`)(env);

test("the family App's secrets are optional, and only their presence reaches a condition", () => {
  const secrets = WF.on.workflow_call.secrets;
  assert.deepEqual(Object.keys(secrets).sort(), ['FAMILY_BOT_APP_ID', 'FAMILY_BOT_PRIVATE_KEY']);
  for (const [name, sec] of Object.entries(secrets)) assert.equal(sec.required, false, `${name} must be optional`);
  assert.deepEqual(JOB.env, {
    FAMILY_APP_ID_SET: "${{ secrets.FAMILY_BOT_APP_ID != '' }}",
    FAMILY_APP_KEY_SET: "${{ secrets.FAMILY_BOT_PRIVATE_KEY != '' }}",
  }, 'the job env carries whether each secret is set, never its value');
  const cases = [
    { id: 'false', key: 'false', check: false, mint: false },
    { id: 'true', key: 'true', check: false, mint: true },
    { id: 'true', key: 'false', check: true, mint: false },
    { id: 'false', key: 'true', check: true, mint: false },
  ];
  for (const c of cases) {
    const env = { FAMILY_APP_ID_SET: c.id, FAMILY_APP_KEY_SET: c.key };
    assert.equal(evalIf(APP_CHECK.if, env), c.check, `half-config guard for ${JSON.stringify(env)}`);
    assert.equal(evalIf(MINT.if, env), c.mint, `mint for ${JSON.stringify(env)}`);
  }
  const r = spawnSync('bash', ['-c', APP_CHECK.run], { encoding: 'utf8' });
  assert.equal(r.status, 1, 'half a configuration fails the job');
  assert.match(r.stdout, /^::error::.*FAMILY_BOT_APP_ID.*FAMILY_BOT_PRIVATE_KEY/m);
  const order = JOB.steps.map((s) => s.id || s.name);
  assert.ok(order.indexOf(APP_CHECK.id || APP_CHECK.name) < order.indexOf('app') && order.indexOf('app') < order.indexOf('merge'), 'guard, then mint, then merge');
});

test("the merge's token is land-bot-pr's token: this repo only, contents and pull-requests write, nothing more", () => {
  assert.equal(MINT.uses, LAND_MINT.uses);
  assert.equal(MINT.uses, 'actions/create-github-app-token@v3');
  const normalise = (w) => JSON.stringify(w)
    .replace('${{ secrets.FAMILY_BOT_APP_ID }}', 'ID').replace('${{ inputs.app-id }}', 'ID')
    .replace('${{ secrets.FAMILY_BOT_PRIVATE_KEY }}', 'KEY').replace('${{ inputs.app-private-key }}', 'KEY');
  assert.equal(normalise(MINT.with), normalise(LAND_MINT.with), 'the two mints must ask for the same token');
  assert.deepEqual(Object.keys(MINT.with).sort(), ['client-id', 'permission-contents', 'permission-pull-requests', 'private-key']);
});

test('the key reaches the mint step and nothing else, in a job that runs nothing from the repository', () => {
  const naming = JOB.steps.filter((s) => /secrets\.FAMILY_BOT_PRIVATE_KEY/.test(JSON.stringify(s))).map((s) => s.id);
  assert.deepEqual(naming, ['app']);
  for (const s of JOB.steps) {
    assert.doesNotMatch(JSON.stringify(s.env ?? {}), /secrets\./, `"${s.name}" puts a secret in a shell's environment`);
    assert.ok(!s.uses || s.uses === 'actions/create-github-app-token@v3', `"${s.name}" uses ${s.uses}: this job runs no other action`);
    assert.doesNotMatch(String(s.run ?? ''), /\bnpm (ci|install|i|run|exec|test)\b|\bnpx\b|actions\/checkout/, `"${s.name}" runs code from the repository`);
  }
  assert.equal(STEP.env.GH_TOKEN, '${{ steps.app.outputs.token || github.token }}', 'the merge uses the App when it was minted');
  assert.equal(STEP.env.IDENTITY, "${{ steps.app.outcome == 'success' && 'app' || 'default' }}");
  assert.equal(DIGEST.env.GH_TOKEN, '${{ github.token }}', 'the digest comment keeps the default token');
});

test('the merge says which identity made it, and a refusal says why', () => {
  const asApp = runStep({ commits: meta(['jsdom', 'direct:development']), env: { IDENTITY: 'app' } });
  assert.equal(asApp.status, 0, asApp.out);
  assert.match(asApp.out, /^Merged Dependabot PR #77\nMerged as the family App\.$/m);
  const asDefault = runStep({ commits: meta(['jsdom', 'direct:development']), env: { IDENTITY: 'default' } });
  assert.match(asDefault.out, /Merged with the default token: no family App secrets reached this workflow\./);
  const refusedApp = runStep({ commits: meta(['jsdom', 'direct:development']), env: { IDENTITY: 'app', FAKE_MERGE_EXIT: '1' } });
  assert.equal(refusedApp.status, 1);
  assert.match(refusedApp.out, /::error::The family App's merge of Dependabot PR #77 was refused/);
  assert.doesNotMatch(refusedApp.out, /^Merged/m);
  const refusedDefault = runStep({ commits: meta(['jsdom', 'direct:development']), env: { IDENTITY: 'default', FAKE_MERGE_EXIT: '1' } });
  assert.equal(refusedDefault.status, 1);
  assert.match(refusedDefault.out, /::error::.*no family App secrets reached this workflow.*FAMILY_BOT_APP_ID and FAMILY_BOT_PRIVATE_KEY/);
});

test("this repo's own caller passes the two secrets by name", () => {
  const self = parse(readFileSync(join(ROOT, '.github', 'workflows', 'dependabot-merge-self.yml'), 'utf8'));
  assert.deepEqual(self.jobs.merge.secrets, {
    FAMILY_BOT_APP_ID: '${{ secrets.FAMILY_BOT_APP_ID }}',
    FAMILY_BOT_PRIVATE_KEY: '${{ secrets.FAMILY_BOT_PRIVATE_KEY }}',
  });
});
