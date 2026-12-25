// Tests that READ the workflows — the first in this repo that do.
//
// Four reusable workflows here carry the upkeep of fourteen repos, and until
// this file they were validated only by being executed: family-ci.yml,
// release.yml and dependabot-merge.yml by this repo's own callers, and
// kit-pin-bump.yml by NOBODY here — this repo pins no kit, so it has no caller
// of that workflow, and every edit to it is first executed in the
// consumer repos, at the monthly bump after their pin rolls, on a schedule
// whose failure notified nobody. That
// is how it stayed broken for five weeks in four repos.
//
// A workflow run can only prove the paths it takes. What this file proves is
// the part a run cannot: that each file parses, that every input a workflow
// reads is one it declares (an undeclared `inputs.x` evaluates to '' with no
// error — a silent no-op knob), that every caller passes only declared inputs
// and every required one, that every `steps.<id>` / `needs.<job>` reference
// resolves, and the handful of step shapes the docs make promises about — the
// GITHUB_TOKEN export on both check steps (its absence in one of them cost
// JFS-Sports four silent weeks), `persist-credentials: false` on every
// checkout, the setup-node precedence trick, and the action-pinning policy.
//
// The last group holds the cross-file invariants MAINTENANCE.md listed as
// "prose only": the version guard against package.json `files`, the one Node
// version, the test list against the test files on disk, CLAUDE.md's
// kit-pin-bump input list against the inputs the workflow actually declares,
// and README's job list against the bins the package ships.
//
// Since 2026-11-13 (FAM-2) it also holds how this repo's own code is reached:
// family-ci and the bump check vendor-cli out at the commit they were CALLED
// at — `job.workflow_sha`, GitHub's record of the call; the resolve script is
// run here against a pinned call, a branch, a tag and a context missing the
// field — the bump calls land-bot-pr from that checkout, the one nested call
// that cannot is pinned by release SHA, no `uses:` names `@main`, every
// workflow grants nothing at the top level and each job exactly its measured
// grants, the self-callers gate their workflow_run jobs, and the install
// defaults run no package scripts. Since 0.24.1 that nested pin is checked
// against the commit it names, which is the one thing here that needs the
// network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WF_DIR = join(ROOT, '.github', 'workflows');
const FILES = readdirSync(WF_DIR).filter((f) => /\.ya?ml$/.test(f)).sort();
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const PKG = JSON.parse(read('package.json'));

// `uniqueKeys` makes a duplicated mapping key an ERROR rather than a silent
// last-one-wins, which is what GitHub's own parser refuses too.
function parse(src) {
  const doc = parseDocument(src, { uniqueKeys: true });
  return { errors: doc.errors.map((e) => e.message), value: doc.errors.length ? null : doc.toJS() };
}

const WF = Object.fromEntries(
  FILES.map((file) => {
    const src = readFileSync(join(WF_DIR, file), 'utf8');
    return [file, { file, src, ...parse(src) }];
  })
);
const wf = (file) => WF[file].value;

// The family's shared composite actions, `.github/actions/<name>/action.yml`.
const ACTIONS_DIR = join(ROOT, '.github', 'actions');
const ACTIONS = Object.fromEntries(
  (existsSync(ACTIONS_DIR) ? readdirSync(ACTIONS_DIR) : []).sort().map((name) => {
    const src = readFileSync(join(ACTIONS_DIR, name, 'action.yml'), 'utf8');
    return [name, { name, src, ...parse(src) }];
  })
);
/** The action a step's `uses:` names when it is one of THIS repo's: the path
 *  into the checkout the bump makes of this repo at its own commit
 *  (`./.jfs-family/vendor-cli/.github/actions/<name>`), or the spelling a
 *  consumer uses, pinned to a release's commit
 *  (`jsvolos63/vendor-cli/.github/actions/<name>@<sha>`). `@main` is neither:
 *  the pinning test names it as this repo's own code at a mutable ref. */
const localAction = (uses) => (/^(?:\.\/\.jfs-family\/vendor-cli|jsvolos63\/vendor-cli)\/\.github\/actions\/([^@/]+)(?:@[0-9a-f]{40})?$/i.exec(uses || '') || [])[1] || null;

/** The one-line step that keeps the bump's tooling checkout out of its PR. */
const EXCLUDE_SCRIPT = `echo '/.jfs-family/' >> "$(git rev-parse --git-dir)/info/exclude"`;

/** The signature check, one retry and only one — the second run's failure is
 *  the step's (the `||` group ends on it). The same literal JFS-Sports' suite
 *  pins in its own check lists. */
const RETRY = "npm audit signatures || { echo '::warning::npm audit signatures failed; retrying once in 20 s'; sleep 20; npm audit signatures; }";

/** Every string leaf under `node` — where GitHub expressions live. Comments
 *  are not in the parsed tree, so prose ABOUT an input never counts as a use. */
function* strings(node) {
  if (typeof node === 'string') yield node;
  else if (Array.isArray(node)) for (const v of node) yield* strings(v);
  else if (node && typeof node === 'object') for (const v of Object.values(node)) yield* strings(v);
}

const callInputs = (w) => (w && w.on && typeof w.on === 'object' && w.on.workflow_call ? w.on.workflow_call.inputs || {} : null);
const REUSABLE = FILES.filter((f) => callInputs(wf(f)) !== null);
const allSteps = (w) => Object.values(w.jobs || {}).flatMap((j) => j.steps || []);

/** The workflow file a job's `uses:` points at, when it is one of THIS repo's:
 *  `./.github/workflows/x.yml` (the self-callers) or the spelling consumers
 *  use, pinned to a release's commit (kit-pin-bump.yml's release job calls
 *  release.yml that way, since a nested call can be neither local nor an
 *  expression). `@main` is deliberately NOT matched: the pinning test names
 *  it. `loose` admits any ref, for the docs' examples, which show the shape
 *  with a placeholder where a real commit would go. */
function localTarget(uses, { loose = false } = {}) {
  const m =
    /^\.\/\.github\/workflows\/([^@/]+)$/.exec(uses) ||
    (loose
      ? /^jsvolos63\/vendor-cli\/\.github\/workflows\/([^@/]+)@\S+$/i.exec(uses)
      : /^jsvolos63\/vendor-cli\/\.github\/workflows\/([^@/]+)@[0-9a-f]{40}$/i.exec(uses));
  return m ? m[1] : null;
}

/** Check one call's `with:` against the called workflow's declared inputs. */
function checkCall(where, targetFile, withBlock) {
  const declared = callInputs(wf(targetFile));
  assert.ok(declared, `${where}: ${targetFile} is not a reusable (workflow_call) workflow`);
  const passed = withBlock || {};
  for (const [k, v] of Object.entries(passed)) {
    assert.ok(k in declared, `${where}: passes \`${k}\`, which ${targetFile} does not declare — GitHub refuses the call`);
    const type = declared[k].type;
    const isExpr = typeof v === 'string' && /^\s*\$\{\{[\s\S]*\}\}\s*$/.test(v);
    if (!isExpr) {
      assert.equal(typeof v, type, `${where}: \`${k}\` is declared ${type} in ${targetFile} but passed ${JSON.stringify(v)}`);
    }
  }
  for (const [k, spec] of Object.entries(declared)) {
    if (spec.required) assert.ok(k in passed, `${where}: omits \`${k}\`, which ${targetFile} requires`);
  }
}

// ------------------------------------------------------------------ parsing

test('every workflow file parses as YAML, with no duplicate keys', () => {
  assert.ok(FILES.length >= 8, `expected the eight workflows, found ${FILES.join(', ')}`);
  for (const f of FILES) assert.deepEqual(WF[f].errors, [], `${f} does not parse`);
  // The four this repo ships to the family must be present AND reusable; a
  // rename that dropped `workflow_call` would pass every other test vacuously.
  for (const f of ['family-ci.yml', 'kit-pin-bump.yml', 'release.yml', 'dependabot-merge.yml']) {
    assert.ok(REUSABLE.includes(f), `${f} is missing or no longer on: workflow_call`);
  }
});

// ------------------------------------------------------------------ inputs

test('every input a reusable workflow reads is one it declares, and every one it declares is read', () => {
  for (const f of REUSABLE) {
    const w = wf(f);
    const declared = new Set(Object.keys(callInputs(w)));
    const used = new Set();
    // Only where expressions are evaluated. An input's own `description` may
    // mention another input by name, and that is not a use.
    for (const s of strings([w.jobs, w.concurrency, w.env, w['run-name']])) {
      for (const m of s.matchAll(/\binputs\.([A-Za-z0-9_-]+)/g)) used.add(m[1]);
    }
    for (const name of used) {
      assert.ok(declared.has(name), `${f} reads inputs.${name}, which it never declares — it evaluates to '' with no error`);
    }
    for (const name of declared) {
      assert.ok(used.has(name), `${f} declares input \`${name}\` but nothing reads it — a knob wired to nothing`);
    }
  }
});

test('every declared input is typed and described, and its default matches its type', () => {
  for (const f of REUSABLE) {
    for (const [name, spec] of Object.entries(callInputs(wf(f)))) {
      const where = `${f} input \`${name}\``;
      assert.ok(['string', 'boolean', 'number'].includes(spec.type), `${where}: type is ${spec.type}`);
      assert.ok(typeof spec.description === 'string' && spec.description.trim(), `${where}: no description`);
      if (spec.required) {
        assert.ok(!('default' in spec), `${where}: required inputs cannot carry a default`);
      } else {
        assert.ok('default' in spec, `${where}: optional with no default — an omitted input reads as '' or false by accident`);
        assert.equal(typeof spec.default, spec.type, `${where}: default ${JSON.stringify(spec.default)} is not a ${spec.type}`);
      }
    }
  }
});

test('every call to a workflow in this repo passes only inputs it declares, and every required one', () => {
  let calls = 0;
  for (const f of FILES) {
    for (const [jobName, job] of Object.entries(wf(f).jobs || {})) {
      const target = job.uses && localTarget(job.uses);
      if (!target) continue;
      assert.ok(FILES.includes(target), `${f} job ${jobName} calls ${target}, which does not exist here`);
      checkCall(`${f} job ${jobName}`, target, job.with);
      calls++;
    }
  }
  // test.yml -> family-ci, release-self -> release, dependabot-merge-self ->
  // dependabot-merge, kit-pin-bump's release job -> release. Fewer means the
  // matcher stopped seeing calls, and every assertion above passed vacuously.
  assert.ok(calls >= 4, `found only ${calls} calls to this repo's workflows`);
});

test('the example callers in CLAUDE.md and README.md are calls the workflows would accept', () => {
  let examples = 0;
  for (const doc of ['CLAUDE.md', 'README.md']) {
    for (const m of read(doc).matchAll(/^```ya?ml\n([\s\S]*?)^```/gm)) {
      const { errors, value } = parse(m[1]);
      assert.deepEqual(errors, [], `${doc}: a yaml example does not parse`);
      for (const [jobName, job] of Object.entries((value && value.jobs) || {})) {
        const target = job.uses && localTarget(job.uses, { loose: true });
        if (!target) continue;
        checkCall(`${doc} example job ${jobName}`, target, job.with);
        // An example that still shows `@main` teaches the thing FAM-2 closed.
        assert.doesNotMatch(job.uses, /@main$/, `${doc} example job ${jobName} calls ${job.uses} at main`);
        examples++;
      }
    }
  }
  assert.ok(examples >= 1, 'CLAUDE.md\'s minimal kit-pin-bump caller was not found');
});

test('CLAUDE.md\'s kit-pin-bump input list names every input the workflow declares', () => {
  const src = read('CLAUDE.md');
  const at = src.indexOf('## Kit pin bump');
  assert.ok(at !== -1, 'CLAUDE.md has no "## Kit pin bump" section');
  const next = src.indexOf('\n## ', at + 1);
  const section = src.slice(at, next === -1 ? undefined : next);
  for (const name of Object.keys(callInputs(wf('kit-pin-bump.yml')))) {
    assert.ok(section.includes(`\`${name}\``), `CLAUDE.md's Kit pin bump section never names input \`${name}\``);
  }
});

// ------------------------------------------------------------------ references

test('every steps.<id> and needs.<job> reference resolves', () => {
  for (const f of FILES) {
    const jobs = wf(f).jobs || {};
    for (const [jobName, job] of Object.entries(jobs)) {
      const where = `${f} job ${jobName}`;
      const byId = new Map((job.steps || []).filter((s) => s.id).map((s) => [s.id, s]));
      const needs = [].concat(job.needs || []);
      for (const s of strings(job)) {
        for (const m of s.matchAll(/\bsteps\.([A-Za-z0-9_-]+)\.(outputs\.([A-Za-z0-9_-]+)|outcome|conclusion)/g)) {
          const step = byId.get(m[1]);
          assert.ok(step, `${where} reads steps.${m[1]}, but no step has that id`);
          // A `run:` step's outputs are whatever it writes to GITHUB_OUTPUT; a
          // name it never writes reads as '' forever. (An action's outputs are
          // the action's to declare.)
          if (m[3] && step.run) {
            assert.ok(step.run.includes(`${m[3]}=`), `${where} reads steps.${m[1]}.outputs.${m[3]}, which that step never writes`);
          }
        }
        for (const m of s.matchAll(/\bneeds\.([A-Za-z0-9_-]+)\.(outputs\.([A-Za-z0-9_-]+)|result)/g)) {
          assert.ok(needs.includes(m[1]), `${where} reads needs.${m[1]} without needing it`);
          assert.ok(jobs[m[1]], `${where} reads needs.${m[1]}, which is not a job`);
          if (m[3]) {
            assert.ok(m[3] in (jobs[m[1]].outputs || {}), `${where} reads needs.${m[1]}.outputs.${m[3]}, which that job does not declare`);
          }
        }
      }
    }
  }
});

test('every workflow_run trigger names a workflow that exists, and a release caller filters to main', () => {
  const names = new Set(FILES.map((f) => wf(f).name));
  let callers = 0;
  for (const f of FILES) {
    const w = wf(f);
    const trig = w.on && typeof w.on === 'object' ? w.on.workflow_run : null;
    if (!trig) continue;
    callers++;
    // A name that matches nothing is not an error anywhere — the trigger just
    // never fires: no release, no Dependabot merge, and no signal.
    for (const n of trig.workflows) assert.ok(names.has(n), `${f} waits on workflow "${n}", and no workflow here is named that`);
    const callsRelease = Object.values(w.jobs).some((j) => j.uses && localTarget(j.uses) === 'release.yml');
    if (callsRelease) {
      assert.deepEqual(trig.branches, ['main'], `${f}: the caller half of release.yml's doubled branch guard is missing`);
    }
  }
  assert.ok(callers >= 2, 'release-self.yml and dependabot-merge-self.yml should both trigger on workflow_run');
});

// ------------------------------------------------------------------ step shapes

test('both steps that run a caller\'s own checks export GITHUB_TOKEN', () => {
  // family-ci's `run` and kit-pin-bump's `check-command` are the SAME command
  // in most callers. When only one of them exported the token, a check that
  // fetched a private branch passed in CI and died in the bump — JFS-Sports,
  // four consecutive silent weeks.
  const checkSteps = [];
  for (const f of REUSABLE) {
    for (const s of allSteps(wf(f))) {
      if (typeof s.run === 'string' && /^\$\{\{\s*inputs\.(run|check-command)\s*\}\}$/.test(s.run.trim())) {
        checkSteps.push([f, s]);
      }
    }
  }
  assert.deepEqual(checkSteps.map(([f]) => f).sort(), ['family-ci.yml', 'kit-pin-bump.yml']);
  for (const [f, s] of checkSteps) {
    assert.equal(s.env && s.env.GITHUB_TOKEN, '${{ github.token }}', `${f} "${s.name}" does not export GITHUB_TOKEN`);
  }
});

test('every checkout leaves no credential behind', () => {
  let n = 0;
  for (const f of FILES) {
    for (const s of allSteps(wf(f))) {
      if (!/^actions\/checkout@/.test(s.uses || '')) continue;
      n++;
      assert.equal(s.with && s.with['persist-credentials'], false, `${f}: a checkout without persist-credentials: false`);
    }
  }
  assert.ok(n >= 7, `expected the seven checkouts, found ${n}`);
});

test('a setup-node step naming a version FILE hands node-version in empty whenever the file is set', () => {
  // setup-node prefers a non-empty node-version OVER node-version-file, so
  // passing both would read the file and then silently ignore it.
  const GUARD = "${{ inputs.node-version-file == '' && inputs.node-version || '' }}";
  let n = 0;
  for (const f of FILES) {
    for (const s of allSteps(wf(f))) {
      if (!/^actions\/setup-node@/.test(s.uses || '')) continue;
      n++;
      const w = s.with || {};
      if ('node-version-file' in w && 'node-version' in w) {
        assert.equal(w['node-version'], GUARD, `${f}: setup-node passes both a version and a file without the guard`);
      }
      assert.ok('node-version-file' in w || 'node-version' in w, `${f}: setup-node with no version at all`);
    }
  }
  assert.ok(n >= 3, `expected three setup-node steps, found ${n}`);
});

test('actions follow the pinning policy: this repo\'s code at its own commit or a release SHA, actions/* by major tag, anything else by full SHA', () => {
  // Read from the RAW text, because the version comment beside a SHA pin is
  // part of the policy and comments are not in the parsed tree. The count is
  // then held against the parsed tree, so a `uses:` the regex failed to see
  // cannot slip through unchecked. The shared actions' own steps count too:
  // a third-party action inside one runs in every job that calls it.
  //
  // This repo's own code is the case that mattered (FAM-2, 2026-11-13):
  // kit-pin-bump.yml called `land-bot-pr@main` and `release.yml@main` from
  // INSIDE itself, so a consumer pinned to a release still handed its write
  // token and the App key to whatever main held that day. Own code is now
  // reached through the checkout the job makes at its own commit (a `./`
  // path into it), or — for the one nested call that can be neither local
  // nor an expression — a release's SHA with the version beside it. Never
  // `@main`.
  let rawCount = 0;
  let parsedCount = 0;
  let ownPins = 0;
  const sources = [
    ...FILES.map((f) => [f, WF[f].src, allSteps(wf(f)).filter((s) => s.uses).length + Object.values(wf(f).jobs || {}).filter((j) => j.uses).length]),
    ...Object.values(ACTIONS).map((a) => [`actions/${a.name}`, a.src, (a.value.runs.steps || []).filter((s) => s.uses).length]),
  ];
  for (const [f, src, parsed] of sources) {
    for (const line of src.split('\n')) {
      const m = /^\s*(?:-\s+)?uses:\s*['"]?([^\s'"#]+)['"]?\s*(?:#\s*(.*))?$/.exec(line);
      if (!m) continue;
      rawCount++;
      const [, ref, comment] = m;
      if (ref.startsWith('./')) {
        // A local path: one of this repo's workflows (the self-callers), or the
        // shared action inside the tooling checkout. Nothing else may be
        // spelled that way.
        const action = localAction(ref);
        assert.ok(localTarget(ref) || action, `${f}: local uses ${ref} is neither a workflow here nor an action in the tooling checkout`);
        if (action) assert.ok(ACTIONS[action], `${f}: uses ${ref}, but .github/actions/${action}/action.yml does not exist`);
        continue;
      }
      if (/^jsvolos63\/vendor-cli\//i.test(ref)) {
        ownPins++;
        assert.match(ref, /@[0-9a-f]{40}$/, `${f}: this repo's own code at a mutable ref (FAM-2): ${ref}`);
        assert.match(comment || '', /^v\d+\.\d+\.\d+$/, `${f}: SHA pin ${ref} has no "# vX.Y.Z" comment naming its release`);
        assert.ok(localTarget(ref) || localAction(ref), `${f}: ${ref} names nothing in this repo`);
        continue;
      }
      if (ref.startsWith('actions/')) {
        assert.match(ref, /^actions\/[a-z0-9-]+@v\d+$/, `${f}: first-party action not on a major tag: ${ref}`);
      } else {
        assert.match(ref, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${f}: third-party action not pinned by full SHA: ${ref}`);
        assert.match(comment || '', /^v\d+\.\d+\.\d+$/, `${f}: SHA pin ${ref} has no "# vX.Y.Z" comment naming its version`);
      }
    }
    parsedCount += parsed;
  }
  assert.equal(rawCount, parsedCount, 'the raw scan and the parsed tree disagree on how many `uses:` there are');
  assert.equal(ownPins, 1, 'exactly one self-reference should be a release pin: the bump\'s nested release.yml call');
});

// The nested release.yml call above, held to the COMMIT it names. The shape test
// passes a SHA that does not exist, or one that is another release than its
// comment says, and checkCall reads the release.yml on disk here, not the one
// that will run; any of the three stops every caller's monthly bump at once.
//
// This is the one test that needs the network: CI's checkout is shallow, with
// no tags, so the tag is asked of the remote and the commit fetched from it
// (public, over https). "No such commit" and "could not ask" are different
// sentences, and both fail: a check that could not run must not read as green.
const NO_SUCH_COMMIT = /not our ref|couldn't find remote ref|unadvertised object/i;

/** Every way the pin `sha` (commented `tag`) is wrong at `remote` for `job`,
 *  the calling job; [] when it is right. Throws when the remote cannot be asked. */
function nestedPinProblems({ remote, sha, tag, file, job }) {
  const dir = mkdtempSync(join(tmpdir(), 'nested-pin-'));
  const git = (...args) => spawnSync('git', args, {
    cwd: dir, encoding: 'utf8', timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  });
  const cannotAsk = (r) => new Error(`could not ask ${remote}, so this says nothing about the pin: ${(r.stderr || r.error?.message || '').trim()}`);
  try {
    assert.equal(git('init', '--quiet', '--bare').status, 0, 'git init');
    const refs = git('ls-remote', remote, `refs/tags/${tag}`, `refs/tags/${tag}^{}`);
    if (refs.status !== 0) throw cannotAsk(refs);
    const got = git('fetch', '--quiet', '--depth=1', remote, sha);
    if (got.status !== 0) {
      if (NO_SUCH_COMMIT.test(got.stderr)) return [`no such commit: ${sha} is not in ${remote}`];
      throw cannotAsk(got);
    }
    const problems = [];
    // An annotated tag lists its own object first and the commit as `^{}`.
    const tagged = refs.stdout.trim().split('\n').at(-1).split(/\s/)[0];
    if (tagged !== sha) problems.push(`${tag} is ${tagged || 'not a tag there'}, not ${sha}`);
    const shown = git('show', `${sha}:.github/workflows/${file}`);
    if (shown.status !== 0) return [...problems, `${sha} has no .github/workflows/${file}`];
    const call = parse(shown.stdout).value?.on?.workflow_call;
    if (call === undefined) return [...problems, `${file} at ${sha} is not on: workflow_call`];
    for (const [kind, passed] of [['input', job.with], ['secret', job.secrets]]) {
      const declared = call?.[`${kind}s`] || {};
      for (const k of Object.keys(passed || {})) {
        if (!(k in declared)) problems.push(`passes ${kind} \`${k}\`, which ${file} at ${tag} does not declare`);
      }
      for (const [k, spec] of Object.entries(declared)) {
        if (spec?.required && !(k in (passed || {}))) problems.push(`omits ${kind} \`${k}\`, which ${file} at ${tag} requires`);
      }
    }
    return problems;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the nested release.yml pin names a real commit, the release its comment says, and a workflow that takes this call', () => {
  const job = wf('kit-pin-bump.yml').jobs.release;
  const m = /uses:\s*(\S+)@([0-9a-f]{40})\s*#\s*(v\d+\.\d+\.\d+)\s*$/m.exec(WF['kit-pin-bump.yml'].src.slice(WF['kit-pin-bump.yml'].src.indexOf('\n  release:')));
  assert.ok(m, 'the release job\'s pin was not found');
  assert.equal(`${m[1]}@${m[2]}`, job.uses, 'the pin read from the text is the one GitHub will run');
  assert.deepEqual(nestedPinProblems({
    remote: 'https://github.com/jsvolos63/vendor-cli.git', sha: m[2], tag: m[3], file: localTarget(job.uses), job,
  }), []);
});

test('meta: the nested-pin check fails on each thing it is for, and tells "no such commit" from "could not ask"', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nested-pin-remote-'));
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    git('config', 'uploadpack.allowAnySHA1InWant', 'true');
    const commit = (yaml, message) => {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
      writeFileSync(join(dir, '.github', 'workflows', 'release.yml'), yaml);
      git('add', '-A'); git('commit', '--quiet', '-m', message);
      return git('rev-parse', 'HEAD');
    };
    const yaml = (inputs) => `on:\n  workflow_call:\n    inputs:\n${inputs}    secrets:\n      TOKEN:\n        required: false\n`;
    const old = commit(yaml('      title:\n        required: true\n'), 'one');
    git('tag', 'v1.0.0');
    const now = commit(yaml('      title:\n        required: true\n      ref:\n        required: true\n'), 'two');
    git('tag', '-a', 'v1.1.0', '-m', 'annotated');
    const check = (over) => nestedPinProblems({ remote: dir, sha: now, tag: 'v1.1.0', file: 'release.yml', job: { with: { title: 't', ref: 'r' } }, ...over });
    assert.deepEqual(check({}), [], 'an annotated tag names its commit too');
    assert.deepEqual(check({ sha: old, tag: 'v1.0.0', job: { with: { title: 't' }, secrets: { TOKEN: 'x' } } }), []);
    assert.deepEqual(check({ tag: 'v1.0.0' }), [`v1.0.0 is ${old}, not ${now}`]);
    assert.deepEqual(check({ tag: 'v9.9.9' }), [`v9.9.9 is not a tag there, not ${now}`]);
    assert.deepEqual(check({ sha: old, tag: 'v1.0.0' }), ['passes input `ref`, which release.yml at v1.0.0 does not declare']);
    assert.deepEqual(check({ job: { with: { title: 't' } } }), ['omits input `ref`, which release.yml at v1.1.0 requires']);
    assert.deepEqual(check({ job: { with: { title: 't', ref: 'r' }, secrets: { KEY: 'x' } } }), ['passes secret `KEY`, which release.yml at v1.1.0 does not declare']);
    const none = '0123456789abcdef0123456789abcdef01234567';
    assert.deepEqual(check({ sha: none }), [`no such commit: ${none} is not in ${dir}`]);
    // Neither of the two requests may turn a failure to ask into an answer:
    // here the tag list is refused, then only the fetch (the remote lists its
    // tags but cannot send the commit).
    assert.throws(() => check({ remote: 'https://127.0.0.1:1/vendor-cli.git' }), /could not ask .*this says nothing about the pin/);
    const blob = git('rev-parse', `${now}:.github/workflows/release.yml`);
    rmSync(join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
    assert.throws(() => check({}), /could not ask .*this says nothing about the pin/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('release.yml refuses a version that is no version, and tags a real one', () => {
  // The real step. node prints `undefined` for a version-file with no version
  // field, and `null` for a null one; both used to be tagged.
  const step = wf('release.yml').jobs.release.steps.find((s) => s.name === 'Create the release when the version is new');
  const go = (json) => {
    const dir = mkdtempSync(join(tmpdir(), 'release-step-'));
    try {
      writeFileSync(join(dir, 'gh'), '#!/usr/bin/env bash\nif [ "$2" = view ]; then exit 1; fi\necho "$*" >> "$FAKE_LOG"\n', { mode: 0o755 });
      writeFileSync(join(dir, 'package.json'), json);
      const r = spawnSync('bash', ['-c', step.run], {
        cwd: dir, encoding: 'utf8',
        env: {
          ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'jsvolos63/example', TARGET_SHA: 'd'.repeat(40),
          TITLE: 'Example', VERSION_FILE: 'package.json', FAKE_LOG: join(dir, 'log'),
        },
      });
      return { status: r.status, out: r.stdout + r.stderr, log: existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8') : '' };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  for (const bad of ['{"name":"x"}', '{"version":null}', '{"version":"undefined"}', '{"version":""}', '{"version":"-1"}', '{"version":"1.0 0"}']) {
    const r = go(bad);
    assert.equal(r.status, 1, `${bad}: ${r.out}`);
    assert.equal(r.log, '', `${bad} was tagged`);
    assert.match(r.out, /::error::refusing to tag suspicious version '.*' from package\.json/);
  }
  const ok = go('{"version":"1.2.3"}');
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.log, `release create v1.2.3 --repo jsvolos63/example --target ${'d'.repeat(40)} --title Example v1.2.3 --generate-notes\n`);
});

test('every shared action parses, reads every input it declares, and is called with declared inputs only', () => {
  for (const a of Object.values(ACTIONS)) {
    assert.deepEqual(a.errors, [], `actions/${a.name}: ${a.errors.join('; ')}`);
    const v = a.value;
    assert.equal(v.runs.using, 'composite', `actions/${a.name} must be a composite action`);
    const declared = Object.keys(v.inputs || {});
    const readInputs = new Set();
    for (const str of strings(v.runs)) for (const m of str.matchAll(/\binputs\.([A-Za-z0-9_-]+)/g)) readInputs.add(m[1]);
    for (const k of declared) {
      assert.ok(readInputs.has(k), `actions/${a.name} declares input \`${k}\` and never reads it`);
      assert.equal(typeof v.inputs[k].description, 'string', `actions/${a.name} input \`${k}\` has no description`);
    }
    for (const k of readInputs) assert.ok(declared.includes(k), `actions/${a.name} reads input \`${k}\`, which it does not declare`);
    for (const [k, out] of Object.entries(v.outputs || {})) {
      const m = /^\$\{\{ steps\.([A-Za-z0-9_-]+)\.outputs\.([A-Za-z0-9_-]+) \}\}$/.exec(out.value);
      assert.ok(m, `actions/${a.name} output \`${k}\` is not a step output`);
      const step = v.runs.steps.find((s) => s.id === m[1]);
      assert.ok(step, `actions/${a.name} output \`${k}\` reads a step that does not exist`);
      if (step.run) assert.ok(step.run.includes(`${m[2]}=`), `actions/${a.name} output \`${k}\`: step ${m[1]} never writes ${m[2]}`);
    }
  }
  for (const f of FILES) {
    for (const s of allSteps(wf(f))) {
      const name = localAction(s.uses);
      if (!name) continue;
      const declared = ACTIONS[name].value.inputs || {};
      for (const k of Object.keys(s.with || {})) assert.ok(k in declared, `${f}: passes \`${k}\` to ${name}, which does not declare it`);
      for (const [k, spec] of Object.entries(declared)) {
        if (spec.required) assert.ok(k in (s.with || {}), `${f}: omits \`${k}\`, which ${name} requires`);
      }
    }
  }
});

// What each job may hold: exactly the grants its runs were measured using
// (2026-11-13, from the family's run logs — the `GITHUB_TOKEN Permissions`
// block of each job: family-ci's `checks` and the bump's `prepare` held
// contents read; `bump` and BearsMockDraft's `land` actions, contents and
// pull-requests write; the Dependabot `merge` contents and pull-requests
// write; `release` contents write; the liveness job contents read and
// issues write). The top level grants nothing, so a job added to any file
// starts with no token at all. A called workflow's job still cannot exceed
// its caller's grant; these are the ceilings this repo declares.
const GRANTS = {
  'family-ci.yml': { checks: { contents: 'read' }, 'version-bump': { contents: 'read' } },
  'kit-pin-bump.yml': {
    prepare: { contents: 'read' },
    bump: { contents: 'write', 'pull-requests': 'write', actions: 'write' },
    release: { contents: 'write' },
  },
  'release.yml': { release: { contents: 'write' } },
  'dependabot-merge.yml': { merge: { contents: 'write', 'pull-requests': 'write' } },
  'test.yml': { 'family-ci': { contents: 'read' } },
  'release-self.yml': { release: { contents: 'write' } },
  'dependabot-merge-self.yml': { merge: { contents: 'write', 'pull-requests': 'write' } },
  'family-liveness.yml': { liveness: { contents: 'read', issues: 'write' } },
};

test('every workflow grants nothing at the top level, every job asks for exactly its measured grants, and every job runs under a timeout', () => {
  assert.deepEqual(Object.keys(GRANTS).sort(), FILES, 'GRANTS names a workflow that is not here, or misses one');
  for (const f of FILES) {
    const w = wf(f);
    assert.deepEqual(w.permissions, {}, `${f}: top-level permissions must be {} — a job asks for its own`);
    assert.deepEqual(Object.keys(w.jobs).sort(), Object.keys(GRANTS[f]).sort(), `${f}: a job GRANTS does not know`);
    for (const [jobName, job] of Object.entries(w.jobs)) {
      assert.deepEqual(job.permissions, GRANTS[f][jobName], `${f} job ${jobName}: not its measured grants`);
      if (job.uses) continue; // a called workflow's jobs carry their own timeouts
      assert.equal(typeof job['timeout-minutes'], 'number', `${f} job ${jobName}: no timeout-minutes`);
    }
  }
});

test('the self-callers gate their workflow_run jobs themselves, as every consumer should', () => {
  // The reusable workflows skip a run that is not theirs, but the CALLER
  // decides when that code is handed a write token or the App key at all
  // (JFS-Sports' JFS-13; the template the consumers carry): the Dependabot
  // merge only for a run Dependabot started on this repo's own branch, the
  // release for a dispatch or a green run of a push to this repo's main —
  // never a pull request's, never a fork's (a fork's branch can be named
  // main).
  const merge = wf('dependabot-merge-self.yml').jobs.merge;
  for (const part of [
    "github.event.workflow_run.actor.login == 'dependabot[bot]'",
    'github.event.workflow_run.head_repository.full_name == github.repository',
  ]) assert.ok(String(merge.if).includes(part), `dependabot-merge-self.yml: the gate lacks ${part}`);
  assert.doesNotMatch(String(merge.if), /\|\|/, 'dependabot-merge-self.yml: the gate must be a conjunction');
  const release = wf('release-self.yml').jobs.release;
  for (const part of [
    "github.event_name == 'workflow_dispatch'",
    "github.event.workflow_run.conclusion == 'success'",
    "github.event.workflow_run.event != 'pull_request'",
    'github.event.workflow_run.head_repository.full_name == github.repository',
  ]) assert.ok(String(release.if).includes(part), `release-self.yml: the gate lacks ${part}`);
  assert.deepEqual(wf('release-self.yml').on.workflow_run.branches, ['main']);
});

test('the reusable defaults install with no package scripts, and the audit steps have their measured shape', () => {
  // FAM-11 / JFS-11: every install ran every package's install scripts — in
  // CI with a token, and in the bump against kit commits resolved seconds
  // ago. `--ignore-scripts` is a FLAG on the install, never an .npmrc rule,
  // so a repo's own `npm run` pre/post hooks still run.
  const ci = callInputs(wf('family-ci.yml'));
  assert.equal(ci['install-command'].default, 'npm ci --ignore-scripts');
  const bump = callInputs(wf('kit-pin-bump.yml'));
  assert.equal(bump['install-command'].default, 'npm ci --ignore-scripts');
  for (const name of ['vendor-sync-command', 'claude-md-sync-command']) {
    assert.match(bump[name].default, /^npm install --ignore-scripts\n/, `kit-pin-bump ${name} re-installs with scripts`);
  }
  // prod-audit covers nothing where every dependency is a devDependency; the
  // whole-tree audit and the signature check are the two steps JFS-Sports
  // ran in its own check list, offered to every caller as inputs.
  const steps = wf('family-ci.yml').jobs.checks.steps;
  const install = steps.findIndex((s) => s.name === 'Install dependencies');
  const audit = steps.findIndex((s) => s.if === 'inputs.audit');
  const sig = steps.findIndex((s) => s.if === 'inputs.audit-signatures');
  assert.ok(audit > install && sig > install, 'both audits run after the install');
  assert.equal(steps[audit].run, 'npm audit --audit-level=high');
  assert.equal(steps[sig].run, RETRY);
  assert.match(RETRY, /^npm audit signatures \|\| \{ [^{}]*; sleep \d+; npm audit signatures; \}$/, 'one retry, and the group ends on the second run');
  // This repo opts into all of it: its whole tree is dev, so prod-audit
  // would cover nothing here.
  const call = wf('test.yml').jobs['family-ci'].with;
  assert.equal(call['install-command'], 'npm ci --ignore-scripts');
  assert.equal(call.audit, true);
  assert.equal(call['audit-signatures'], true);
});

// ------------------------------------------------------------------ the tooling checkout (FAM-2)

test('both reusable workflows check the family tooling out at the commit they were called at, with one shared script', () => {
  // family-ci checked vendor-cli out with no `ref` (main), and the bump
  // called land-bot-pr@main: a consumer pinned to a release ran an old
  // workflow against whatever main held that day. Now each resolves the ref
  // it was called at off the caller's own `uses:` line, checks this repo out
  // there, and proves it in the log. The two copies of the script are held
  // identical here, and the script itself is run in the next test.
  const place = (steps, job) => {
    const tooling = steps.findIndex((s) => s.id === 'tooling');
    assert.ok(tooling >= 0, `${job}: no step with id tooling`);
    // The whole `job` context, as JSON: `job.workflow_sha` is GitHub's record
    // of the commit it fetched the CALLED workflow from (the `github` context
    // is the caller's — measured, see the resolve-script test below).
    assert.deepEqual(steps[tooling].env, { JOB_JSON: '${{ toJSON(job) }}' }, `${job}: the resolve step reads something other than the job context`);
    const checkout = steps.findIndex((s) => /^actions\/checkout@/.test(s.uses || '') && s.with && s.with.repository === 'jsvolos63/vendor-cli');
    assert.ok(checkout > tooling, `${job}: the vendor-cli checkout must follow the resolve step`);
    assert.equal(steps[checkout].with.ref, '${{ steps.tooling.outputs.sha }}', `${job}: the tooling checkout takes no ref, so it fetches main`);
    assert.equal(steps[checkout].with.path, '.jfs-family/vendor-cli');
    const verify = steps.findIndex((s) => s.name === 'Check the family tooling is at that commit');
    assert.ok(verify > checkout, `${job}: the proof step must follow the checkout`);
    assert.deepEqual(steps[verify].env, { SHA: '${{ steps.tooling.outputs.sha }}' });
    return { tooling, checkout, verify, resolve: steps[tooling], proof: steps[verify] };
  };
  const ciSteps = wf('family-ci.yml').jobs.checks.steps;
  const bumpSteps = wf('kit-pin-bump.yml').jobs.bump.steps;
  const ci = place(ciSteps, 'family-ci');
  const bump = place(bumpSteps, 'kit-pin-bump bump');
  assert.equal(bump.resolve.run, ci.resolve.run, 'the two resolve scripts drifted');
  assert.equal(bump.proof.run, ci.proof.run, 'the two proof scripts drifted');
  // family-ci needs the tooling only for the three gates, and vendor-cli's
  // own CI uses its local checkout: the resolve step carries that condition
  // and the two steps after it follow its outcome.
  assert.match(ci.resolve.if, /inputs\.verify-kit-pins \|\| inputs\.claude-md-check \|\| inputs\.maintenance-check/);
  assert.match(ci.resolve.if, /github\.repository != 'jsvolos63\/vendor-cli'/);
  assert.equal(ciSteps[ci.checkout].if, "steps.tooling.outcome == 'success'");
  assert.equal(ciSteps[ci.verify].if, "steps.tooling.outcome == 'success'");
  // The bump calls the action FROM that checkout, after the proof, and keeps
  // the checkout out of the PR it opens — excluded before it exists.
  const land = bumpSteps.findIndex((s) => s.id === 'land');
  assert.equal(bumpSteps[land].uses, './.jfs-family/vendor-cli/.github/actions/land-bot-pr');
  assert.ok(land > bump.verify, 'the action runs after the checkout is proved');
  const exclude = bumpSteps.findIndex((s) => s.run === EXCLUDE_SCRIPT);
  assert.ok(exclude > 0 && exclude < bump.checkout, 'the exclude must be written before the tooling checkout exists');
  // No checkout of this repo, anywhere, takes no ref.
  for (const f of FILES) {
    for (const s of allSteps(wf(f))) {
      if (s.with && s.with.repository === 'jsvolos63/vendor-cli') assert.ok(s.with.ref, `${f}: a vendor-cli checkout with no ref fetches main`);
    }
  }
});

test('the resolve script takes the commit from GitHub\'s record of the call, warns on a mutable ref, and refuses a missing one', () => {
  // The `job` context of a reusable workflow, as measured on FlightCheck run
  // 43414050010 (2026-11-13): check_run_id, status, workflow_repository,
  // workflow_file_path, workflow_ref and workflow_sha — the CALLED workflow's
  // repository, file, ref and commit, where `github.workflow_ref` /
  // `github.workflow_sha` are the caller's. The run API's referenced_workflows
  // (the other record of the same fact) is refused under contents: read.
  const script = wf('family-ci.yml').jobs.checks.steps.find((s) => s.id === 'tooling').run;
  const SHA = 'a'.repeat(40);
  const call = (ref, sha = SHA) => ({
    check_run_id: 131846679004, status: 'success',
    workflow_repository: 'jsvolos63/Vendor-cli', workflow_file_path: '.github/workflows/family-ci.yml',
    workflow_ref: `jsvolos63/Vendor-cli/.github/workflows/family-ci.yml@${ref}`, workflow_sha: sha,
  });
  const run = (job) => {
    const dir = mkdtempSync(join(tmpdir(), 'tooling-ref-'));
    try {
      const out = join(dir, 'github-output');
      const r = spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, JOB_JSON: JSON.stringify(job), GITHUB_OUTPUT: out } });
      return { status: r.status, out: r.stdout + r.stderr, sha: existsSync(out) ? readFileSync(out, 'utf8').trim() : '' };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  let r = run(call(SHA));
  assert.equal(r.status, 0, r.out);
  assert.equal(r.sha, `sha=${SHA}`, 'a pinned call: the commit GitHub fetched the workflow from');
  assert.match(r.out, /Called pinned to commit a{40}/);
  assert.match(r.out, /GitHub's record of this call: \{"workflow_repository":"jsvolos63\/Vendor-cli","workflow_file_path":"\.github\/workflows\/family-ci\.yml","workflow_ref":/, 'the record is in the log, as the proof');
  assert.doesNotMatch(r.out, /::warning::/);

  r = run(call('refs/heads/main'));
  assert.equal(r.status, 0, r.out);
  assert.equal(r.sha, `sha=${SHA}`, 'an unpinned call still gets the commit main resolved to for THIS run');
  assert.match(r.out, /::warning::Called at the mutable ref 'refs\/heads\/main' \(FAM-2\), which GitHub resolved to a{40} for this run/, 'and is told to pin');

  r = run(call('refs/tags/v0.23.0'));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /::warning::Called at the mutable ref 'refs\/tags\/v0\.23\.0'/, 'a tag is a mutable ref too — the policy is a SHA with the version beside it');

  r = run({ check_run_id: 1, status: 'success' });
  assert.equal(r.status, 1, 'no workflow_sha: refuse rather than guess');
  assert.match(r.out, /::error::job\.workflow_sha does not name the commit this reusable workflow was fetched from \(got ''\)/);
  assert.equal(r.sha, '', 'nothing is written to GITHUB_OUTPUT on a refusal');

  r = run(call('refs/heads/main', 'main'));
  assert.equal(r.status, 1, 'a workflow_sha that is not a commit is refused too');
  assert.match(r.out, /\(got 'main'\)/);
});

test('the proof script holds the tooling checkout to the commit the workflow was fetched from', () => {
  const script = wf('family-ci.yml').jobs.checks.steps.find((s) => s.name === 'Check the family tooling is at that commit').run;
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  const dir = mkdtempSync(join(tmpdir(), 'tooling-proof-'));
  try {
    const tooling = join(dir, '.jfs-family', 'vendor-cli');
    mkdirSync(tooling, { recursive: true });
    git(tooling, 'init', '-q');
    writeFileSync(join(tooling, 'package.json'), '{\n  "name": "@jfs/vendor-cli",\n  "version": "0.23.0",\n  "type": "module"\n}\n');
    git(tooling, 'add', '-A');
    git(tooling, 'commit', '-q', '-m', 'x');
    const head = git(tooling, 'rev-parse', 'HEAD').trim();
    const go = (sha) => spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, SHA: sha } });
    let r = go(head);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`jsvolos63/vendor-cli@${head} \\(version 0\\.23\\.0\\); this workflow was fetched from ${head}`), 'the log names the commit and the version');
    r = go('b'.repeat(40));
    assert.equal(r.status, 1, 'a checkout at another commit than the one the workflow was fetched from is refused');
    assert.match(r.stdout, /::error::The family tooling checkout is at/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ repo invariants

test('the version guard covers everything package.json ships', () => {
  // A path in `files` reaches every consumer through its pin; a change to it
  // with no version bump ships two different SHAs under one version label.
  // module-graph/ was missing, and v0.21.5 had to be bumped by hand for it.
  const call = wf('test.yml').jobs['family-ci'].with;
  const guarded = new Set(String(call['version-guard-paths']).split(/\s+/).filter(Boolean));
  for (const shipped of PKG.files) {
    assert.ok(guarded.has(shipped), `package.json ships \`${shipped}\` but test.yml's version-guard-paths does not guard it`);
  }
});

test('one Node: .nvmrc, the declared floor, the monitor and the reusable defaults agree', () => {
  const nvmrc = read('.nvmrc').trim();
  assert.match(nvmrc, /^\d+$/, '.nvmrc should name a bare major');
  assert.equal(PKG.engines.node, `>=${nvmrc}`, 'engines.node should be the .nvmrc major — the floor nobody tests against drifts otherwise');
  // This repo's CI and its monitor both read the file, not a literal beside it.
  assert.equal(wf('test.yml').jobs['family-ci'].with['node-version-file'], '.nvmrc');
  const liveNode = allSteps(wf('family-liveness.yml')).find((s) => /^actions\/setup-node@/.test(s.uses || ''));
  assert.deepEqual(liveNode.with, { 'node-version-file': '.nvmrc' });
  // The consumer defaults are NOT tied to this repo's .nvmrc — moving them
  // retargets every caller that never asked — but they must agree with each
  // other (they used to disagree) and never sit below the declared floor.
  const ci = callInputs(wf('family-ci.yml'))['node-version'].default;
  const bump = callInputs(wf('kit-pin-bump.yml'))['node-version'].default;
  assert.equal(ci, bump, 'family-ci and kit-pin-bump default to different Node majors');
  assert.ok(Number(ci) >= Number(nvmrc), `the reusable default (${ci}) is below the declared floor (${nvmrc})`);
});

test('npm test runs every test file on disk, and names none that is missing', () => {
  const named = PKG.scripts.test.split(/\s+/).filter((t) => t.startsWith('test/')).sort();
  const onDisk = readdirSync(join(ROOT, 'test'))
    .filter((f) => f === 'test.mjs' || f.endsWith('.test.mjs'))
    .map((f) => `test/${f}`)
    .sort();
  // The script names its files rather than globbing, so a new file that is
  // not added to it never runs — in CI or anywhere — and nothing says so.
  assert.deepEqual(named, onDisk);
});

test('README names every bin the package ships', () => {
  // README's numbered list of what this package owns said "five jobs" for
  // months after a sixth and seventh bin shipped; a consumer reading it never
  // learned jfs-sanitizer-policy-sync or jfs-maintenance-sync existed.
  const readme = read('README.md');
  for (const bin of Object.keys(PKG.bin)) {
    assert.ok(readme.includes(`\`${bin}\``), `README.md never names the \`${bin}\` bin`);
  }
});

// ------------------------------------------------------------------ the bump's token split

test('kit-pin-bump runs every untrusted command under a read-only token, and the write job runs no code', () => {
  // The security boundary of the weekly bump (FAM-1 in the 2026-09-26 family
  // audit): `npm install` of kit commits resolved seconds ago, the kits' own
  // vendor CLIs and the caller's check-command all execute code nobody
  // reviewed. They must run in a job whose token is downgraded to
  // `contents: read`, and the job that holds the write token must execute
  // nothing but checkout, patch apply, PR open and merge. A single job that
  // did both is exactly what this workflow was until the split.
  const w = wf('kit-pin-bump.yml');
  const jobs = w.jobs;
  const runsUntrusted = (job) => (job.steps || []).some((s) => typeof s.run === 'string'
    && /\$\{\{\s*inputs\.(install-command|vendor-sync-command|claude-md-sync-command|maintenance-sync-command|version-bump-command|check-command)\s*\}\}|\bnpm\b|\bnpx\b/.test(s.run));
  const holdsWrite = (job) => Object.values(job.permissions || {}).includes('write')
    || (job.steps || []).some((s) => /create-pull-request/.test(s.uses || '') || /gh pr merge/.test(s.run || ''));
  const untrusted = Object.entries(jobs).filter(([, j]) => !j.uses && runsUntrusted(j)).map(([n]) => n);
  const writers = Object.entries(jobs).filter(([, j]) => !j.uses && holdsWrite(j)).map(([n]) => n);
  assert.deepEqual(untrusted, ['prepare'], 'the untrusted commands moved out of the read-only job');
  assert.deepEqual(writers, ['bump'], 'a job other than the write job holds the write token or merges');
  assert.deepEqual(jobs.prepare.permissions, { contents: 'read' }, 'prepare must be downgraded to contents: read and nothing else');
  assert.ok(!runsUntrusted(jobs.bump), 'the write job runs an install/npm/inputs command');
  assert.equal(jobs.bump.needs, 'prepare', 'the write job must depend on the read-only job');
  // The hand-over is a patch, never a checkout of a branch the untrusted job
  // pushed: `git apply` treats the bumped tree as data.
  assert.ok((jobs.bump.steps || []).some((s) => /git apply/.test(s.run || '')), 'the write job must apply the patch with git apply');
  assert.ok((jobs.prepare.steps || []).some((s) => /upload-artifact@/.test(s.uses || '')), 'prepare must upload the patch artifact');
  // And the untrusted job never gets to hand over a .github/ or .claude/
  // edit: it refuses early, and the write job refuses again after applying,
  // since only the write job's copy is out of the untrusted code's reach.
  const refuses = (s) => /grep -q?E '\^\\\.\(github\|claude\)\/'/.test(s.run || '') && /exit 1/.test(s.run || '');
  assert.ok((jobs.prepare.steps || []).some(refuses), 'prepare must refuse a patch that touches .github/ or .claude/');
  const apply = (jobs.bump.steps || []).find((s) => /git apply/.test(s.run || ''));
  assert.ok(refuses(apply), 'the write job must re-check the applied patch for .github/ and .claude/ paths');
  assert.ok(apply.run.indexOf('git apply') < apply.run.indexOf('grep -E'), 'the write job checks what it applied, after applying it');
});

test("the write job's path refusal holds on a real patch", () => {
  // Runs the apply step's real script in a scratch repo: an ordinary bump
  // applies, and a patch reaching .github/actions/ (which no token permission
  // protects), .github/workflows/ or .claude/ is refused before anything opens.
  const script = wf('kit-pin-bump.yml').jobs.bump.steps.find((s) => /git apply/.test(s.run || '')).run;
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  const dir = mkdtempSync(join(tmpdir(), 'bump-apply-'));
  try {
    const make = (files) => {
      const src = join(dir, `src-${Math.random().toString(36).slice(2)}`);
      mkdirSync(src); git(src, 'init', '-q'); git(src, 'commit', '-q', '--allow-empty', '-m', 'base');
      for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(src, f)), { recursive: true }); writeFileSync(join(src, f), body); }
      git(src, 'add', '-A');
      return git(src, 'diff', '--cached', '--binary');
    };
    const applyIn = (patch) => {
      const dst = join(dir, `dst-${Math.random().toString(36).slice(2)}`);
      mkdirSync(dst); git(dst, 'init', '-q'); git(dst, 'commit', '-q', '--allow-empty', '-m', 'base');
      writeFileSync(join(dir, 'kit-pin-bump.patch'), patch);
      return spawnSync('bash', ['-eo', 'pipefail', '-c', script], { cwd: dst, encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: dir } });
    };
    const ok = applyIn(make({ 'package.json': '{}\n', 'js/vendor/news-kit.js': 'export {};\n', 'CLAUDE.md': 'x\n' }));
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    for (const bad of ['.github/actions/land/action.yml', '.github/workflows/ci.yml', '.claude/settings.json']) {
      const r = applyIn(make({ 'package.json': '{}\n', [bad]: 'x\n' }));
      assert.equal(r.status, 1, `${bad} was not refused`);
      assert.match(r.stdout, /::error::The bump patch changes paths a pin bump must never touch/);
      assert.ok(r.stdout.includes(bad), `the refusal names ${bad}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const APPLY_SCRIPT = [
  'git apply --index --whitespace=nowarn "$RUNNER_TEMP/kit-pin-bump.patch"',
  "if refused=$(git diff --cached --name-only | grep -E '^\\.(github|claude)/'); then",
  '  echo "::error::The bump patch changes paths a pin bump must never touch; nothing is opened:"',
  '  while IFS= read -r path; do echo "  $path"; done <<<"$refused"',
  '  exit 1',
  'fi',
  'git status --short',
  '',
].join('\n');

test("kit-pin-bump hands the family App's secrets to the write job alone, and only to land-bot-pr", () => {
  // The private key mints a token for every repo the App is installed on, so
  // it may only reach a job that has run nothing from the repository: a step
  // earlier in the same job can rewrite the action on the runner's disk. That
  // is the bump job, whose steps are checkout, apply a patch, land. Secrets a
  // job never references never reach its runner, so `prepare` must not name
  // them anywhere.
  const w = wf('kit-pin-bump.yml');
  assert.deepEqual(Object.keys(w.on.workflow_call.secrets).sort(), ['FAMILY_BOT_APP_ID', 'FAMILY_BOT_PRIVATE_KEY']);
  for (const [name, sec] of Object.entries(w.on.workflow_call.secrets)) {
    assert.equal(sec.required, false, `${name} must be optional: a repo without it keeps the default token`);
  }
  const referencing = Object.entries(w.jobs).filter(([, j]) => /\bsecrets\./.test(JSON.stringify(j))).map(([n]) => n);
  assert.deepEqual(referencing, ['bump'], 'only the write job may name a secret');
  const steps = w.jobs.bump.steps.filter((s) => /\bsecrets\./.test(JSON.stringify(s)));
  assert.deepEqual(steps.map((s) => s.id), ['land'], 'and only in its land-bot-pr step');
  assert.deepEqual(
    { id: steps[0].with['app-id'], key: steps[0].with['app-private-key'] },
    { id: '${{ secrets.FAMILY_BOT_APP_ID }}', key: '${{ secrets.FAMILY_BOT_PRIVATE_KEY }}' },
  );
  // Nothing before the land step runs repo code (the untrusted-command test
  // above holds the whole job; this holds the order too).
  const at = w.jobs.bump.steps.findIndex((s) => s.id === 'land');
  // Exactly the apply with its path refusal, the resolve of the commit this
  // workflow was called at, the exclude that keeps the tooling checkout out
  // of the PR, and the proof of that checkout — git, grep, sed and shell
  // builtins over files already on the runner, and identical to family-ci's
  // copies where a copy exists. Any other command here would run before the
  // key arrives.
  const familyCi = wf('family-ci.yml').jobs.checks.steps;
  const preKey = new Set([
    APPLY_SCRIPT,
    familyCi.find((s) => s.id === 'tooling').run,
    EXCLUDE_SCRIPT,
    familyCi.find((s) => s.name === 'Check the family tooling is at that commit').run,
  ]);
  for (const script of preKey) assert.doesNotMatch(script, /\b(npm|npx|node)\b/, 'a pre-key script runs a package manager or node');
  for (const s of w.jobs.bump.steps.slice(0, at)) {
    assert.ok(!s.run || preKey.has(s.run), `"${s.name}" runs something before the key arrives`);
    assert.ok(!s.uses || /^actions\/(checkout|download-artifact)@v\d+$/.test(s.uses), `"${s.name}" uses ${s.uses} before the key arrives`);
  }
  // No workflow in this repo forwards every secret it holds.
  for (const f of FILES) {
    assert.doesNotMatch(readFileSync(join(WF_DIR, f), 'utf8'), /^\s*secrets:\s*inherit\b/m, `${f} uses secrets: inherit`);
  }
});

test('land-bot-pr merges whenever an open PR exists, not only when this run created or updated it', () => {
  // create-pull-request (v8.1.1) reports operation 'none' — with the PR number
  // set — when a retry rebuilds a branch that is even with its remote. The
  // documented contract is that a refused merge reds the run, so the merge
  // must still be attempted then. Measured against the pinned action bundle.
  const steps = ACTIONS['land-bot-pr'].value.runs.steps;
  const merge = steps.find((s) => s.id === 'merge');
  assert.ok(merge, 'land-bot-pr has no step with id merge');
  assert.equal(merge.if, "inputs.auto-merge == 'true' && steps.cpr.outputs.pull-request-number != ''");
  assert.equal(steps.find((s) => s.id === 'ci').if, "steps.cpr.outputs.pull-request-number != ''");
  for (const s of steps) assert.doesNotMatch(String(s.if || ''), /pull-request-operation/);
});

test('land-bot-pr signs the commit with a bot token (the default one, or the family App\'s), so a signature rule is never what refuses its merge', () => {
  // Bot merges have been refused since branch protection went on (2026-11-02).
  // Signing did not fix that (Netlify-kit #59: signed, both required checks
  // green, still refused; MAINTENANCE.md FAM-1 (b)), but it keeps signatures
  // out of the question and the commit verified. Both tokens the action may
  // use are bot tokens: the default GITHUB_TOKEN, or an installation token of
  // the family App.
  const a = ACTIONS['land-bot-pr'].value;
  const cpr = a.runs.steps.filter((s) => /create-pull-request@/.test(s.uses || ''));
  assert.equal(cpr.length, 1, 'expected exactly one create-pull-request step');
  assert.equal(cpr[0].with['sign-commits'], true, 'sign-commits must be true');
  assert.equal(cpr[0].with.token, '${{ steps.app.outputs.token || inputs.token }}');
  assert.equal(a.runs.steps.find((s) => s.id === 'app').uses, 'actions/create-github-app-token@v3');
  assert.equal(a.inputs.token.default, '${{ github.token }}', 'signing needs a bot token; a PAT makes unsigned commits');
  // No workflow in this repo opens a PR any other way, or hands the action
  // another token.
  for (const f of FILES) {
    assert.ok(!allSteps(wf(f)).some((s) => /create-pull-request@/.test(s.uses || '')), `${f} opens a PR without land-bot-pr`);
    for (const s of allSteps(wf(f)).filter((x) => localAction(x.uses) === 'land-bot-pr')) {
      assert.ok(!('token' in (s.with || {})), `${f} passes land-bot-pr a token of its own`);
    }
  }
});

test('kit-pin-bump exposes the merge it made as a workflow output, empty when nothing merged', () => {
  // A caller that runs its own CI on main after the bump (market-monitor's
  // ci-on-main) gates on this; without it that job fired on every run, merged
  // or not. The value must be the bump job's own output, which is written
  // only by the merge step.
  const w = wf('kit-pin-bump.yml');
  const out = w.on.workflow_call.outputs?.['merge-sha'];
  assert.ok(out, 'workflow_call.outputs.merge-sha is missing');
  assert.equal(out.value, '${{ jobs.bump.outputs.merge-sha }}');
  assert.equal(typeof out.description, 'string');
  assert.equal(w.jobs.bump.outputs['merge-sha'], '${{ steps.land.outputs.merge-sha }}');
  assert.equal(w.jobs.bump.steps.find((st) => st.id === 'land').uses, './.jfs-family/vendor-cli/.github/actions/land-bot-pr');
  assert.equal(ACTIONS['land-bot-pr'].value.outputs['merge-sha'].value, '${{ steps.merge.outputs.merge-sha }}');
});

test('kit-pin-bump carries BOTH canonical blocks, the MAINTENANCE.md one only where the file exists', () => {
  const w = wf('kit-pin-bump.yml');
  const inputs = w.on.workflow_call.inputs;
  assert.match(inputs['claude-md-sync-command'].default, /jfs-claude-md-sync/);
  assert.match(inputs['maintenance-sync-command'].default, /\[ -f MAINTENANCE\.md \].*jfs-maintenance-sync/);
  const steps = w.jobs.prepare.steps.map((s) => s.name || '');
  const md = steps.indexOf('Sync the CLAUDE.md family-conventions block');
  const maint = steps.indexOf('Sync the MAINTENANCE.md family-maintenance block');
  const check = steps.indexOf("Run the repo's CI checks against the bumped tree");
  assert.ok(md >= 0 && maint > md && check > maint, 'both syncs must run, CLAUDE.md first (it installs the bumped CLI), before the checks');
});

// ------------------------------------------------------------------ the liveness issue

test('family-liveness runs daily, and comments only when its findings change or a week has passed', { skip: spawnSync('jq', ['--version']).status !== 0 && 'jq not installed' }, () => {
  // Daily since 2026-11-05: weekly left the Bears refreshes stuck from a
  // Tuesday with the next report due the Monday after. Daily must not mean a
  // daily comment, or the rolling issue becomes noise nobody reads.
  const w = wf('family-liveness.yml');
  assert.deepEqual(w.on.schedule, [{ cron: '10 8 * * *' }]);
  const step = w.jobs.liveness.steps.find((s) => s.name === 'Open or update the liveness issue');
  const FP = 'aaaaaaaaaaaaaaaa';
  const fake = `#!/usr/bin/env bash
case "$1 $2" in
  "issue list") printf '%s\\n' "$FAKE_EXISTING" ;;
  "issue create"|"issue comment") echo "$1 $2 $3" >> "$FAKE_LOG" ;;
  api*)
    q=''; url=''; while [ $# -gt 0 ]; do case "$1" in --jq) q="$2"; shift;; --paginate) ;; api) ;; *) url="$1";; esac; shift; done
    case "$url" in *"/comments"*) f="$FAKE_COMMENTS";; *) f="$FAKE_ISSUE";; esac
    jq -r "$q" "$f" ;;
  *) echo "fake gh: unexpected: $*" >&2; exit 64 ;;
esac
`;
  const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const report = (fp) => `## Family automation liveness — needs-attention\n\n- x\n\n<!-- liveness-fingerprint: ${fp} -->\n`;
  const comment = (fp, daysAgo, login = 'github-actions[bot]') => ({ user: { login }, created_at: iso(daysAgo), body: report(fp) });
  const go = ({ existing = '60', fp = FP, comments = [], issue = { body: 'old body', created_at: iso(40) } } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'liveness-issue-'));
    try {
      writeFileSync(join(dir, 'gh'), fake, { mode: 0o755 });
      writeFileSync(join(dir, 'report.md'), report(fp));
      writeFileSync(join(dir, 'comments.json'), JSON.stringify(comments));
      writeFileSync(join(dir, 'issue.json'), JSON.stringify(issue));
      const r = spawnSync('bash', ['-c', step.run], {
        cwd: dir, encoding: 'utf8',
        env: {
          ...process.env, PATH: `${dir}:${process.env.PATH}`, STATUS: '1', REMIND_SECONDS: step.env.REMIND_SECONDS,
          GITHUB_REPOSITORY: 'jsvolos63/vendor-cli', FAKE_EXISTING: existing, FAKE_LOG: join(dir, 'log'),
          FAKE_COMMENTS: join(dir, 'comments.json'), FAKE_ISSUE: join(dir, 'issue.json'),
        },
      });
      const log = existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim() : '';
      return { status: r.status, out: r.stdout + r.stderr, log };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  assert.equal(go({ existing: '' }).log, 'issue create --title', 'no open issue: open one');
  // Same findings as yesterday's report: quiet, and still a clean exit (the
  // run is reddened by the step after this one).
  const same = go({ comments: [comment('bbbbbbbbbbbbbbbb', 3), comment(FP, 1)] });
  assert.equal(same.status, 0, same.out);
  assert.equal(same.log, '');
  assert.match(same.out, /no new comment until they change or a week passes/);
  assert.equal(go({ comments: [comment(FP, 7)] }).log, 'issue comment 60', 'a week on, the same report is posted again');
  assert.equal(go({ comments: [comment('bbbbbbbbbbbbbbbb', 0.1)] }).log, 'issue comment 60', 'new findings are news at once');
  assert.equal(go({ comments: [comment(FP, 1), comment('bbbbbbbbbbbbbbbb', 0.5)] }).log, 'issue comment 60', 'the NEWEST report decides');
  assert.equal(go({ comments: [comment(FP, 1, 'someone')] }).log, 'issue comment 60', 'only this job\'s own reports count');
  assert.equal(go().log, 'issue comment 60', 'an issue with no fingerprinted report yet gets one');
  // An issue this job opened yesterday carries the fingerprint in its body.
  assert.equal(go({ issue: { body: report(FP), created_at: iso(1) } }).log, '');
  // A report with no fingerprint (an old script) is always posted.
  assert.equal(go({ fp: 'nope', comments: [comment(FP, 1)] }).log, 'issue comment 60');
});

// The family App's key lives in each repo's `family-bot` environment, whose
// deployment branch rule admits only the default branch: a REPOSITORY secret
// is readable by a workflow pushed to any branch, and this key mints write
// tokens for every family repo. A job reads environment secrets only when it
// names the environment, so exactly the two jobs that hold the key name it,
// and nothing that runs untrusted code does: an `environment:` on `prepare`
// would hand the key to the code the read/write split keeps it away from.
test('only the two jobs that hold the App key name the family-bot environment', () => {
  const named = [];
  for (const f of FILES) {
    for (const [name, job] of Object.entries(wf(f).jobs || {})) {
      if (job.environment !== undefined) named.push(`${f}:${name}=${JSON.stringify(job.environment)}`);
    }
  }
  assert.deepEqual(named.sort(), ['dependabot-merge.yml:merge="family-bot"', 'kit-pin-bump.yml:bump="family-bot"']);
  // Each of those jobs is the one that reads the two secrets.
  for (const [f, job] of [['kit-pin-bump.yml', 'bump'], ['dependabot-merge.yml', 'merge']]) {
    const jobs = wf(f).jobs;
    const readers = Object.entries(jobs).filter(([, j]) => /secrets\.FAMILY_BOT_PRIVATE_KEY/.test(JSON.stringify(j))).map(([n]) => n);
    assert.deepEqual(readers, [job], `${f}: the key is read by ${readers}, not by the job that names the environment`);
  }
});
