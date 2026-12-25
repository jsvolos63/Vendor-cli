// Tests for tools/family-liveness.mjs — the family automation liveness check.
//
// Only the pure decision logic is exercised here: the script reads fifteen
// repos over the network, so the suite tests what DECIDES, not what fetches.
// The three properties below are the ones that, had they held, would have
// caught the five-week silent kit-pin outage of September 2026, so each is a
// regression test for a real failure rather than for the code's shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'tools', 'family-liveness.mjs');
const {
  newestScheduledPerWorkflow, parseKitPins, renderMarkdown, redOnDefaultBranch, pullHealth, isRed, autoBranchNames,
  workflowInventory, judgedWorkflows, isHeldLabel, recordsPull, triageBotPulls, heldAcross, HOLD_LABEL,
  readyPulls, findingsFingerprint, READY_PR_HOURS,
  pinVerdict, pinLag, BUMP_WORKFLOW,
  alertsVerdict, newestVersionTag, consumerFacing, CONSUMER_WORKFLOWS, UNRELEASED_WORKFLOW_DAYS,
} =
  await import(pathToFileURL(SCRIPT));

const NOW_FIXED = Date.parse('2026-10-01T09:00:00Z');

const run = (path, name, started, conclusion, status = 'completed') => ({
  path: `.github/workflows/${path}`,
  name,
  status,
  conclusion,
  run_started_at: started,
  html_url: `https://example.invalid/${path}/${started}`,
});

test('the newest scheduled run is taken PER WORKFLOW, not per repo', () => {
  // The outage's exact shape: a repo whose CI and release runs are green while
  // one cron has failed every week for a month. A repo-level "latest run"
  // reports that repo healthy.
  const rows = newestScheduledPerWorkflow(
    [
      run('kit-pin-bump.yml', 'Kit pin bump', '2026-09-21T07:06:48Z', 'failure'),
      run('kit-pin-bump.yml', 'Kit pin bump', '2026-08-17T07:37:44Z', 'success'),
      run('smoke.yml', 'Smoke', '2026-09-22T11:00:00Z', 'success'),
    ],
    Date.parse('2026-09-22T12:00:00Z')
  );
  const byWorkflow = Object.fromEntries(rows.map((r) => [r.workflow, r]));
  assert.deepEqual(Object.keys(byWorkflow).sort(), ['kit-pin-bump.yml', 'smoke.yml']);
  assert.equal(byWorkflow['kit-pin-bump.yml'].conclusion, 'failure');
  assert.equal(byWorkflow['smoke.yml'].conclusion, 'success');
  // And the age is what turns "it failed" into "it has been failing for weeks".
  assert.ok(byWorkflow['kit-pin-bump.yml'].ageDays > 1);
  assert.ok(byWorkflow['smoke.yml'].ageDays < 1);
});

test('an in-progress run never masks the completed one behind it', () => {
  // Taking a queued/in-progress run as newest would hide the failure that is
  // the whole signal, and it has no conclusion to report.
  const rows = newestScheduledPerWorkflow(
    [
      run('kit-pin-bump.yml', 'Kit pin bump', '2026-09-28T07:00:00Z', null, 'in_progress'),
      run('kit-pin-bump.yml', 'Kit pin bump', '2026-09-21T07:06:48Z', 'failure'),
    ],
    Date.parse('2026-09-28T07:01:00Z')
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].conclusion, 'failure');
});

test('no scheduled runs at all is an empty list, not an error', () => {
  assert.deepEqual(newestScheduledPerWorkflow([]), []);
  assert.deepEqual(newestScheduledPerWorkflow(undefined), []);
});

test('kit pins are read from dependencies AND devDependencies', () => {
  // A kit pins vendor-cli in `dependencies` (its vendor shim resolves the CLI
  // from inside the package); an app pins every kit in `devDependencies`.
  // Scanning one block is how a pin goes unwatched — which is what happened.
  const pins = parseKitPins({
    dependencies: { '@jfs/vendor-cli': 'github:jsvolos63/vendor-cli#276274b63dea9e88d36e70f7e77bc49e6e97e96b' },
    devDependencies: {
      '@jfs/news-kit': 'news-kit#1d8e9fc5285aceb2b25541001d2294666f163bd5',
      '@jfs/pwa-kit': 'github:jsvolos63/pwa-kit#78a7420d81944256a920a452eb1c77c4dfad3da6',
      eslint: '^10.9.1',
    },
  });
  assert.deepEqual(pins, {
    'vendor-cli': '276274b63dea9e88d36e70f7e77bc49e6e97e96b',
    'news-kit': '1d8e9fc5285aceb2b25541001d2294666f163bd5',
    'pwa-kit': '78a7420d81944256a920a452eb1c77c4dfad3da6',
  });
});

test('a pin with no resolvable SHA is omitted rather than guessed at', () => {
  assert.deepEqual(parseKitPins({ devDependencies: { '@jfs/news-kit': 'github:jsvolos63/news-kit' } }), {});
  assert.deepEqual(parseKitPins({ devDependencies: { '@jfs/news-kit': 'news-kit#main' } }), {});
  assert.deepEqual(parseKitPins({}), {});
});

test('only branches UNDER auto/ count, though the API matches the bare prefix', () => {
  assert.deepEqual(
    autoBranchNames([
      { ref: 'refs/heads/auto/kit-pin-bump' },
      { ref: 'refs/heads/auto/refresh-schedule' },
      { ref: 'refs/heads/automation-notes' },
      { ref: 'refs/heads/auto' },
    ]),
    ['auto/kit-pin-bump', 'auto/refresh-schedule']
  );
  assert.deepEqual(autoBranchNames(null), []);
});

test('the markdown report never presents could-not-check as a clean bill of health', () => {
  const md = renderMarkdown(
    'could-not-check',
    [],
    ['pwa-kit: /repos/x: HTTP 403'],
    [{ repo: 'pwa-kit', kind: 'kit', scheduled: [], stranded: [], stalePulls: [], stalePins: [], unchecked: ['x'] }]
  );
  assert.match(md, /Could not check/);
  assert.match(md, /not a clean bill of health/);
  assert.doesNotMatch(md, /Every repo's last scheduled run succeeded/);
});

test('a healthy report says so and lists no findings', () => {
  const md = renderMarkdown('healthy', [], [], [
    { repo: 'Weather', kind: 'app', scheduled: [{ workflow: 'kit-pin-bump.yml', conclusion: 'success', ageDays: 1 }], stranded: [], stalePulls: [], stalePins: [] },
  ]);
  assert.match(md, /Every repo's last scheduled run succeeded/);
  assert.doesNotMatch(md, /Could not check/);
  assert.match(md, /kit-pin-bump ✓/);
});

test('a stranded branch and a behind pin both reach the report body', () => {
  const md = renderMarkdown(
    'needs-attention',
    ['pwa-kit: branch `auto/kit-pin-bump` has been pushed with no open pull request'],
    [],
    [{ repo: 'pwa-kit', kind: 'kit', scheduled: [{ workflow: 'kit-pin-bump.yml', conclusion: 'failure', ageDays: 7 }], stranded: ['auto/kit-pin-bump'], stalePulls: [], stalePins: [{ kit: 'vendor-cli', sha: '276274b', behind: 8 }] }]
  );
  assert.match(md, /1 finding\b/);
  assert.match(md, /auto\/kit-pin-bump/);
  assert.match(md, /vendor-cli −8/);
  assert.match(md, /✗ failure/);
});

test('with no token the script exits 2 — never 0 — and says why', () => {
  // The load-bearing case. An unconfigured monitor reporting success is the one
  // failure mode that makes this worse than having no monitor at all.
  const res = spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env: { ...process.env, FAMILY_READ_TOKEN: '', GH_TOKEN: '' },
  });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /COULD NOT CHECK|no FAMILY_READ_TOKEN/);
  assert.match(res.stderr, /must never read as a\s*\n?\s*healthy family|healthy family/);
});

test('--json with no token is machine-readably could-not-check, and still exits 2', () => {
  const res = spawnSync(process.execPath, [SCRIPT, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, FAMILY_READ_TOKEN: '', GH_TOKEN: '' },
  });
  assert.equal(res.status, 2);
  assert.deepEqual(JSON.parse(res.stdout), { status: 'could-not-check', reason: 'no token' });
});

// ---------------------------------------------------------------------------
// The default branch and the open bot PRs — where a canonical-text edit in
// THIS repo shows up first. Merging a change to family/family-conventions.md
// reddens each consumer's push and PR runs as its pin rolls (every one at
// once before the pins, thirteen repos one time), and none of that is a
// scheduled run.

const branchRun = (path, event, started, conclusion, status = 'completed') => ({
  ...run(path, path, started, conclusion, status),
  event,
});

test('a red push run on the default branch is reported, and a later green run clears it', () => {
  const now = Date.parse('2026-09-22T12:00:00Z');
  const red = redOnDefaultBranch([branchRun('ci.yml', 'push', '2026-09-22T10:00:00Z', 'failure')], now);
  assert.equal(red.length, 1);
  assert.equal(red[0].workflow, 'ci.yml');
  assert.equal(red[0].event, 'push');
  // A dispatch that went green afterwards is the branch being green NOW.
  assert.deepEqual(
    redOnDefaultBranch(
      [
        branchRun('ci.yml', 'push', '2026-09-22T10:00:00Z', 'failure'),
        branchRun('ci.yml', 'workflow_dispatch', '2026-09-22T11:00:00Z', 'success'),
      ],
      now
    ),
    []
  );
});

test('a red dispatch is cleared by a later green SCHEDULED run of the same workflow', () => {
  // news-kit, measured: a kit-pin-bump dispatch that failed 36 days ago, with
  // every scheduled run since green. Ignoring scheduled runs here reported it
  // "red on main" for ever.
  assert.deepEqual(
    redOnDefaultBranch([
      branchRun('kit-pin-bump.yml', 'workflow_dispatch', '2026-08-17T10:00:00Z', 'failure'),
      branchRun('kit-pin-bump.yml', 'schedule', '2026-09-21T06:41:00Z', 'success'),
    ]),
    []
  );
});

test('a retired workflow is judged by neither view', () => {
  // BearsMockDraft, measured: refresh-news.yml's last scheduled run failed and
  // then the file was deleted; it was reported every week, 98 days on.
  const existing = new Set(['.github/workflows/ci.yml']);
  const retired = run('refresh-news.yml', 'Refresh news', '2026-06-16T09:00:00Z', 'failure');
  assert.equal(newestScheduledPerWorkflow([retired], Date.parse('2026-09-22T12:00:00Z'), existing).length, 0);
  assert.equal(newestScheduledPerWorkflow([retired], Date.parse('2026-09-22T12:00:00Z')).length, 1);
  assert.deepEqual(redOnDefaultBranch([{ ...retired, event: 'workflow_dispatch' }], undefined, existing), []);
});

test('the inventory knows which workflows exist and which GitHub disabled for inactivity', () => {
  const inv = workflowInventory([
    { path: '.github/workflows/ci.yml', state: 'active' },
    { path: '.github/workflows/refresh-schedule.yml', state: 'disabled_inactivity' },
    { path: 'dynamic/dependabot/dependabot-updates', state: 'active' },
  ]);
  assert.deepEqual([...inv.existing].sort(), [
    '.github/workflows/ci.yml',
    '.github/workflows/refresh-schedule.yml',
    'dynamic/dependabot/dependabot-updates',
  ]);
  assert.deepEqual(inv.disabled, ['refresh-schedule.yml']);
  assert.deepEqual(workflowInventory(undefined), { existing: new Set(), disabled: [] });
});

test('the monitor never judges its own workflow, and nothing else is dropped', () => {
  // Its run goes red whenever it has a finding; judging that run would latch
  // the monitor red for ever after its first bad Monday.
  const paths = ['.github/workflows/test.yml', '.github/workflows/family-liveness.yml'];
  assert.deepEqual([...judgedWorkflows('vendor-cli', new Set(paths))], ['.github/workflows/test.yml']);
  assert.deepEqual([...judgedWorkflows('Vendor-cli', new Set(paths))], ['.github/workflows/test.yml']);
  // Only in the hub: a same-named file anywhere else is that repo's automation.
  assert.deepEqual([...judgedWorkflows('Weather', new Set(paths))], paths);
  // A copy, not the inventory itself.
  const inv = new Set(paths);
  judgedWorkflows('vendor-cli', inv);
  assert.equal(inv.size, 2);
});

test('the default-branch view ignores what it must not judge', () => {
  const runs = [
    // question 1's own half, reported there
    branchRun('kit-pin-bump.yml', 'schedule', '2026-09-22T07:00:00Z', 'failure'),
    // a fork's PR from a branch that happens to be named main
    branchRun('ci.yml', 'pull_request', '2026-09-22T07:00:00Z', 'failure'),
    // Dependabot's own machinery, not the repo's automation
    { ...branchRun('x', 'dynamic', '2026-09-22T07:00:00Z', 'failure'), path: 'dynamic/dependabot/dependabot-updates' },
    // skipped and cancelled are by design in the family's callers
    branchRun('release.yml', 'workflow_run', '2026-09-22T07:00:00Z', 'skipped'),
    branchRun('deploy.yml', 'push', '2026-09-22T07:00:00Z', 'cancelled'),
    // an in-progress run neither reports nor masks
    branchRun('test.yml', 'push', '2026-09-22T08:00:00Z', null, 'in_progress'),
    branchRun('test.yml', 'push', '2026-09-22T07:00:00Z', 'success'),
  ];
  assert.deepEqual(redOnDefaultBranch(runs), []);
  assert.equal(isRed('timed_out'), true);
  assert.equal(isRed('startup_failure'), true);
  assert.equal(isRed('cancelled'), false);
});

test('an open PR is red when its newest run of any workflow failed, and conflicted only when GitHub says dirty', () => {
  const headRun = (path, name, started, conclusion, status = 'completed') => ({
    path: `.github/workflows/${path}`, name, run_started_at: started, status, conclusion,
  });
  const runs = [
    headRun('ci.yml', 'CI', '2026-09-22T10:00:00Z', 'failure'),
    headRun('ci.yml', 'CI', '2026-09-22T09:00:00Z', 'success'),
    headRun('dependabot-merge.yml', 'Dependabot merge', '2026-09-22T10:05:00Z', 'skipped'),
    headRun('other.yml', 'Still running', '2026-09-22T10:06:00Z', null, 'in_progress'),
  ];
  const rc = (h) => ({ red: h.red, conflicted: h.conflicted });
  assert.deepEqual(rc(pullHealth({ mergeable_state: 'clean' }, runs)), { red: ['CI'], conflicted: false });
  // A later green run of the SAME workflow (a re-run, a dispatch) clears it.
  assert.deepEqual(
    rc(pullHealth({ mergeable_state: 'clean' }, [...runs, headRun('ci.yml', 'CI', '2026-09-22T11:00:00Z', 'success')])),
    { red: [], conflicted: false }
  );
  assert.deepEqual(rc(pullHealth({ mergeable_state: 'dirty' }, [])), { red: [], conflicted: true });
  // GitHub computes mergeability lazily; `unknown` is not a conflict.
  assert.deepEqual(rc(pullHealth({ mergeable_state: 'unknown' }, [headRun('ci.yml', 'CI', '2026-09-22T10:00:00Z', 'success')])), {
    red: [],
    conflicted: false,
  });
});

test('a PR is green only when every workflow\'s newest run on its head finished clean and one succeeded', () => {
  const r = (path, started, conclusion, { status = 'completed', updated = started } = {}) => ({
    path: `.github/workflows/${path}`, name: path, run_started_at: started, updated_at: updated, status, conclusion,
  });
  // The shape of every bot PR under the 2026-11 protection: its own
  // pull_request run waits for approval (action_required), and the dispatched
  // run beside it, newer, succeeded. Green, since the last run finished.
  const bot = [
    r('ci.yml', '2026-11-05T04:00:00Z', 'action_required'),
    r('ci.yml', '2026-11-05T04:01:00Z', 'success', { updated: '2026-11-05T04:03:00Z' }),
    r('dependabot-merge.yml', '2026-11-05T04:03:30Z', 'skipped', { updated: '2026-11-05T04:03:40Z' }),
  ];
  assert.deepEqual(pullHealth({ mergeable_state: 'blocked' }, bot), {
    red: [], conflicted: false, green: true, greenSince: '2026-11-05T04:03:40Z',
  });
  // The waiting run alone is not green: nothing passed.
  assert.equal(pullHealth({}, [bot[0]]).green, false);
  // Anything still running holds it back, whatever finished before.
  assert.equal(pullHealth({}, [...bot, r('ci.yml', '2026-11-05T05:00:00Z', null, { status: 'in_progress' })]).green, false);
  // Red or conflicted is never green.
  assert.equal(pullHealth({}, [...bot, r('lint.yml', '2026-11-05T04:02:00Z', 'failure')]).green, false);
  assert.equal(pullHealth({ mergeable_state: 'dirty' }, bot).green, false);
  assert.equal(pullHealth({}, []).green, false, 'no runs at all is not green');
  assert.equal(pullHealth({}, [bot[0]]).greenSince, null);
});

test('a PR is ready-and-left-open once green for a day, bot or person, unless held on the record', () => {
  const now = Date.parse('2026-11-06T12:00:00Z');
  const since = (h) => new Date(now - h * 3_600_000).toISOString();
  const health = new Map([
    [1, { red: [], conflicted: false, green: true, greenSince: since(READY_PR_HOURS + 1) }],
    [2, { red: [], conflicted: false, green: true, greenSince: since(READY_PR_HOURS - 1) }],
    [3, { red: [], conflicted: false, green: true, greenSince: since(72) }],
    [4, { red: [], conflicted: false, green: true, greenSince: since(72) }],
    [5, { red: [], conflicted: false, green: true, greenSince: since(72) }],
    [6, { red: ['CI'], conflicted: false, green: false, greenSince: null }],
    [7, { red: [], conflicted: false, green: true, greenSince: since(72) }],
  ]);
  const pulls = [
    { ...pr(1, { bot: false }) },
    { ...pr(2, { bot: false }) },
    { ...pr(3, { bot: true }) },
    { ...pr(4, { bot: false, labels: ['hold'] }) },
    { ...pr(5, { bot: false, labels: ['hold'] }) },
    { ...pr(6, { bot: true }) },
    { ...pr(7, { bot: false }), draft: true },
    { ...pr(8, { bot: false }) }, // its verdict could not be read
  ];
  const doc = 'The owner is reviewing #4 by hand.';
  const out = readyPulls(pulls, health, doc, now);
  assert.deepEqual(out.map((p) => p.number), [1, 3, 5]);
  assert.equal(Math.round(out[0].hours), READY_PR_HOURS + 1);
  assert.equal(out[1].bot, true);
  // #5's label has no record behind it, and an unread record mutes nothing.
  assert.deepEqual(readyPulls(pulls, health, null, now).map((p) => p.number), [1, 3, 4, 5]);
});

test('the fingerprint is the set of finding keys, not their wording, order or repeats', () => {
  const a = findingsFingerprint(['Weather|ready-pr|9', 'BearsMockDraft|scheduled|refresh-schedule.yml|failure']);
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.equal(findingsFingerprint(['BearsMockDraft|scheduled|refresh-schedule.yml|failure', 'Weather|ready-pr|9', 'Weather|ready-pr|9']), a);
  assert.notEqual(findingsFingerprint(['Weather|ready-pr|9']), a, 'a finding gone is news');
  assert.notEqual(findingsFingerprint(['Weather|ready-pr|9', 'BearsMockDraft|scheduled|refresh-schedule.yml|success']), a);
  // Could-not-check counts by repo, not by its error text, which varies.
  assert.equal(
    findingsFingerprint([], ['pwa-kit: HTTP 502 on /repos/x']),
    findingsFingerprint([], ['pwa-kit: fetch failed after 30000 ms'])
  );
  assert.notEqual(findingsFingerprint([], ['pwa-kit: x']), findingsFingerprint([]));
});

test('the report carries the default-branch and bot-PR columns, and tolerates rows without them', () => {
  const md = renderMarkdown('needs-attention', ['x'], [], [
    {
      repo: 'Weather', kind: 'app', scheduled: [], stranded: [], stalePulls: [], stalePins: [],
      redOnMain: [{ workflow: 'ci.yml', event: 'push', conclusion: 'failure', ageDays: 0 }],
      badPulls: [{ number: 154, red: ['family-ci / checks'], conflicted: true }],
    },
    { repo: 'pwa-kit', kind: 'kit', scheduled: [], stranded: [], stalePulls: [], stalePins: [] },
  ]);
  assert.match(md, /red on default branch/);
  assert.match(md, /ci ✗ failure/);
  assert.match(md, /#154 red\+conflicted/);
  assert.match(md, /\| pwa-kit \| _none_ \| — \|/);
});

// End to end: the real script, its real main(), a stubbed GitHub API. The pure
// tests above prove what decides; these prove the decisions reach the exit
// code — and that could-not-check still outranks a finding.
const STUB = `
import { appendFileSync } from 'node:fs';
const sha = 'a'.repeat(40);
const over = JSON.parse(process.env.LIVENESS_STUB || '{}');
globalThis.fetch = async (url) => {
  const u = new URL(url);
  const key = u.pathname + u.search;
  if (process.env.LIVENESS_LOG) appendFileSync(process.env.LIVENESS_LOG, key + '\\n');
  for (const [prefix, r] of Object.entries(over)) {
    if (key.startsWith(prefix)) {
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
    }
  }
  const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
  const p = u.pathname;
  if (/\\/actions\\/runs$/.test(p)) return ok({ workflow_runs: [] });
  if (/\\/actions\\/workflows$/.test(p)) {
    return ok({ workflows: ['ci.yml', 'kit-pin-bump.yml', 'test.yml'].map((f) => ({ path: '.github/workflows/' + f, state: 'active' })) });
  }
  // The newest release is main's head, so nothing waits for one.
  if (/\\/git\\/matching-refs\\/tags\\//.test(p)) return ok([{ ref: 'refs/tags/v0.9.0' }, { ref: 'refs/tags/v0.24.0' }]);
  if (/\\/vendor-cli\\/compare\\/v0\\.24\\.0\\.\\.\\.main$/.test(p)) return ok({ status: 'identical', commits: [], files: [] });
  if (/\\/git\\/matching-refs\\//.test(p)) return ok([]);
  // What a token with no Dependabot-alerts permission is told of a repo whose
  // alerts are ON (measured 2026-12-25). The ONE 403 that is an answer: a
  // quiet family still exits 0 on it.
  if (/\\/dependabot\\/alerts$/.test(p)) {
    return new Response(JSON.stringify({ message: 'Resource not accessible by personal access token', status: '403' }), { status: 403 });
  }
  if (/\\/pulls$/.test(p)) return ok([]);
  if (/\\/contents\\/package\\.json$/.test(p)) return new Response('{}', { status: 404 });
  if (/\\/branches\\//.test(p)) return ok({ commit: { sha } });
  if (/^\\/repos\\/[^/]+\\/[^/]+$/.test(p)) return ok({ default_branch: 'main' });
  return new Response('{}', { status: 500 });
};
`;

/** Runs the real script against the stub. `requests` is every API path+query
 *  it asked for, in order — what the budget tests read. */
function runStubbed(overrides, args = ['--json']) {
  const dir = mkdtempSync(join(tmpdir(), 'liveness-stub-'));
  try {
    const stub = join(dir, 'stub.mjs');
    const log = join(dir, 'requests.log');
    writeFileSync(stub, STUB);
    const res = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, SCRIPT, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env, FAMILY_READ_TOKEN: 'stub', GH_TOKEN: '', LIVENESS_STUB: JSON.stringify(overrides),
        LIVENESS_LOG: log,
      },
    });
    res.requests = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return res;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const RED_MAIN = {
  '/repos/jsvolos63/Weather/actions/runs?branch=main&event=push': {
    body: { workflow_runs: [{ ...branchRun('ci.yml', 'push', '2026-09-22T10:00:00Z', 'failure') }] },
  },
};

test('end to end: a quiet family exits 0', () => {
  const res = runStubbed({});
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(res.stdout).status, 'healthy');
});

test('end to end: a consumer red on its default branch exits 1 and names the workflow', () => {
  const res = runStubbed(RED_MAIN);
  assert.equal(res.status, 1, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.status, 'needs-attention');
  assert.ok(out.findings.some((f) => /^Weather: `ci\.yml` is red on main/.test(f)), out.findings.join('\n'));
});

test('end to end: a red bot PR exits 1 even when it is a day old', () => {
  const res = runStubbed({
    '/repos/jsvolos63/Weather/pulls?': {
      body: [{
        number: 154, title: 'Bump jsdom', head: { ref: 'dependabot/npm_and_yarn/jsdom-30', sha: 'b'.repeat(40) },
        user: { login: 'dependabot[bot]', type: 'Bot' }, created_at: new Date(Date.now() - 86_400_000).toISOString(),
        html_url: 'https://example.invalid/154',
      }],
    },
    '/repos/jsvolos63/Weather/pulls/154': { body: { mergeable_state: 'clean' } },
    // The check-runs endpoint needs the Checks permission, which the
    // documented token scope does not grant: reading it would turn this repo
    // into could-not-check (exit 2) instead of reporting the red PR. Every
    // call stays inside that scope, with one exception, the Dependabot alerts
    // endpoint: GitHub refuses that one in two different sentences, and which
    // one it uses is the answer (see the alerts tests below).
    '/repos/jsvolos63/Weather/commits/': { status: 403 },
    '/repos/jsvolos63/Weather/actions/runs?head_sha=': {
      body: { workflow_runs: [{ ...branchRun('ci.yml', 'pull_request', '2026-09-22T10:00:00Z', 'failure'), name: 'CI' }] },
    },
  });
  assert.equal(res.status, 1, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.ok(out.findings.some((f) => /bot PR #154 .* is red \(CI\)/.test(f)), out.findings.join('\n'));
});

test('end to end: a stranded auto/ branch is found, and a look-alike branch is not', () => {
  const res = runStubbed({
    '/repos/jsvolos63/pwa-kit/git/matching-refs/heads/auto': {
      body: [{ ref: 'refs/heads/auto/kit-pin-bump' }, { ref: 'refs/heads/automation-notes' }],
    },
  });
  assert.equal(res.status, 1, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out.findings.filter((f) => f.startsWith('pwa-kit:')).length, 1, out.findings.join('\n'));
  assert.match(out.findings.find((f) => f.startsWith('pwa-kit:')), /`auto\/kit-pin-bump` has been pushed with no open pull request/);
});

test('end to end: a workflow GitHub disabled for inactivity is a finding', () => {
  const res = runStubbed({
    '/repos/jsvolos63/Zepbound-/actions/workflows': {
      body: { workflows: [{ path: '.github/workflows/zepbound-reminder.yml', state: 'disabled_inactivity' }] },
    },
  });
  assert.equal(res.status, 1, res.stderr);
  assert.ok(JSON.parse(res.stdout).findings.some((f) => /^Zepbound-: `zepbound-reminder\.yml` has been DISABLED/.test(f)));
});

test('end to end: a workflow red on its schedule AND its latest dispatch is reported once', () => {
  const failed = (event, started) => branchRun('kit-pin-bump.yml', event, started, 'failure');
  const res = runStubbed({
    '/repos/jsvolos63/pwa-kit/actions/runs?event=schedule': { body: { workflow_runs: [failed('schedule', '2026-09-21T06:41:00Z')] } },
    '/repos/jsvolos63/pwa-kit/actions/runs?branch=main&event=workflow_dispatch': {
      body: { workflow_runs: [failed('workflow_dispatch', '2026-09-22T21:53:00Z')] },
    },
  });
  assert.equal(res.status, 1, res.stderr);
  const lines = JSON.parse(res.stdout).findings.filter((f) => f.startsWith('pwa-kit:'));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /scheduled `kit-pin-bump\.yml`/);
});

test('end to end: a red dispatch that a later green scheduled run superseded is not reported', () => {
  // The scheduled list is fetched once and handed to BOTH views; the
  // default-branch view needs it to know the branch is green NOW.
  const res = runStubbed({
    '/repos/jsvolos63/news-kit/actions/runs?event=schedule': {
      body: { workflow_runs: [branchRun('kit-pin-bump.yml', 'schedule', '2026-09-21T06:41:00Z', 'success')] },
    },
    '/repos/jsvolos63/news-kit/actions/runs?branch=main&event=workflow_dispatch': {
      body: { workflow_runs: [branchRun('kit-pin-bump.yml', 'workflow_dispatch', '2026-08-17T10:00:00Z', 'failure')] },
    },
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(JSON.parse(res.stdout).status, 'healthy');
});

test('end to end: red runs of the monitor itself are not a finding, so it cannot latch itself red', () => {
  // family-liveness.yml fails its run on every finding and every could-not-check
  // (run 35789279594 did, before FAMILY_READ_TOKEN existed). A family that is
  // otherwise healthy must still read healthy.
  const own = (event, started, path = 'family-liveness.yml') => ({
    ...branchRun(path, event, started, 'failure'), name: 'Family liveness',
  });
  const vendorCli = (path) => ({
    '/repos/jsvolos63/vendor-cli/actions/workflows': {
      body: { workflows: ['test.yml', 'family-liveness.yml'].map((f) => ({ path: '.github/workflows/' + f, state: 'active' })) },
    },
    '/repos/jsvolos63/vendor-cli/actions/runs?event=schedule': {
      body: { workflow_runs: [own('schedule', '2026-09-21T08:10:00Z', path)] },
    },
    '/repos/jsvolos63/vendor-cli/actions/runs?branch=main&event=workflow_dispatch': {
      body: { workflow_runs: [own('workflow_dispatch', '2026-09-22T21:53:00Z', path)] },
    },
  });
  const res = runStubbed(vendorCli('family-liveness.yml'));
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(JSON.parse(res.stdout).status, 'healthy');
  // The control: the same red runs on vendor-cli's CI are still findings.
  const ctl = runStubbed(vendorCli('test.yml'));
  assert.equal(ctl.status, 1, ctl.stdout + ctl.stderr);
  assert.ok(JSON.parse(ctl.stdout).findings.some((f) => /^vendor-cli: scheduled `test\.yml`/.test(f)));
});

test('end to end: could-not-check on the new endpoints still outranks a finding — exit 2, never 1 or 0', () => {
  const res = runStubbed({
    ...RED_MAIN,
    '/repos/jsvolos63/John-s-News/actions/runs?branch=main&event=push': { status: 500 },
  });
  assert.equal(res.status, 2, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.status, 'could-not-check');
  assert.ok(out.findings.length >= 1, 'the Weather finding should still be reported alongside');
  assert.ok(out.unchecked.some((u) => u.startsWith('John-s-News:')), out.unchecked.join('\n'));
});

// ---------------------------------------------------------------------------
// A bot PR held ON PURPOSE. Some are: a major the triage said to hold, with
// the decision and its lifting condition in the repo's MAINTENANCE.md
// (Surf-Tracker #256, @extractus/article-extractor 9.x, red by design; #273,
// @netlify/blobs 11). Reported every Monday, they would keep the run red for
// ever. The label `hold` lists such a PR as held instead — but only when
// MAINTENANCE.md names it, so a label can never mute a PR by itself.

test('the hold label is the whole name, in any case, and nothing else', () => {
  assert.equal(HOLD_LABEL, 'hold');
  assert.equal(isHeldLabel(['hold']), true);
  assert.equal(isHeldLabel(['dependencies', 'Hold']), true);
  assert.equal(isHeldLabel([{ name: 'HOLD' }]), true);
  assert.equal(isHeldLabel(['on hold']), false);
  assert.equal(isHeldLabel(['holding', 'hold-off']), false);
  assert.equal(isHeldLabel([]), false);
  assert.equal(isHeldLabel(undefined), false);
});

test('a PR is recorded only by its exact number, in the repo-specific half', () => {
  const doc = [
    '# Maintaining Surf-Tracker', '',
    '| **`@netlify/blobs`** (Dependabot #273) | 8.2.0 → 11.1.0 | **HOLD** |',
    'Dependabot keeps #256 open meanwhile.',
    'Upstream: pwa-kit#28 and &#300; are not ours.',
    '<!-- jfs-family-maintenance:start — managed by jfs-maintenance-sync; edit family/maintenance.md in @jfs/vendor-cli -->',
    'Canonical text, identical in fourteen repos: see #999.',
    '<!-- jfs-family-maintenance:end -->',
    '| 2026-09-23 | Weekly | #400 held, with conditions |',
  ].join('\n');
  assert.equal(recordsPull(doc, 256), true);
  assert.equal(recordsPull(doc, 273), true);
  // The run log sits outside the block in some repos, after it in others.
  assert.equal(recordsPull(doc, 400), true);
  // Prefixes and extensions of a recorded number are other PRs.
  assert.equal(recordsPull(doc, 25), false);
  assert.equal(recordsPull(doc, 2560), false);
  assert.equal(recordsPull(doc, 27), false);
  // Another repo's PR, and an HTML entity, are not this repo's PR.
  assert.equal(recordsPull(doc, 28), false);
  assert.equal(recordsPull(doc, 300), false);
  // The canonical block can record no one repo's decision.
  assert.equal(recordsPull(doc, 999), false);
  assert.equal(recordsPull(null, 256), false);
  assert.equal(recordsPull(doc, '256'), false);
});

const pr = (number, { bot = true, ageDays = 1, labels = [] } = {}) => ({
  number, title: `PR ${number}`, bot, ageDays, labels, url: `https://example.invalid/pull/${number}`,
});
const verdicts = (entries) => new Map(entries.map(([n, red, conflicted = false]) => [n, { red, conflicted }]));

test('held AND recorded: listed as held, never stale, red or conflicted', () => {
  const t = triageBotPulls(
    [pr(256, { ageDays: 20, labels: ['hold'] })],
    verdicts([[256, ['CI'], true]]),
    'Dependabot #256 — HOLD until upstream restores unwrap-on-disallowed.'
  );
  assert.deepEqual(t.stalePulls, []);
  assert.deepEqual(t.badPulls, []);
  assert.deepEqual(t.unrecorded, []);
  assert.deepEqual(t.held, [
    { number: 256, title: 'PR 256', ageDays: 20, url: 'https://example.invalid/pull/256', red: ['CI'], conflicted: true },
  ]);
});

test('held but NOT recorded: unrecorded, and judged exactly as if unlabelled', () => {
  const t = triageBotPulls(
    [pr(256, { ageDays: 20, labels: ['hold'] }), pr(12, { labels: ['hold'] })],
    verdicts([[256, ['CI']], [12, []]]),
    'Only #273 is held here.'
  );
  assert.deepEqual(t.held, []);
  assert.deepEqual(t.unrecorded.map((p) => p.number), [256, 12]);
  // The label muted nothing: the stale red PR is still both.
  assert.deepEqual(t.stalePulls.map((p) => p.number), [256]);
  assert.deepEqual(t.badPulls.map((p) => p.number), [256]);
});

test('a record that was never read mutes nothing and accuses nothing', () => {
  // main() passes null when MAINTENANCE.md could not be read, and reports
  // that as could-not-check; the PR is judged as unlabelled meanwhile.
  const t = triageBotPulls([pr(256, { ageDays: 20, labels: ['hold'] })], verdicts([[256, ['CI']]]), null);
  assert.deepEqual(t.held, []);
  assert.deepEqual(t.unrecorded, []);
  assert.deepEqual(t.stalePulls.map((p) => p.number), [256]);
  assert.deepEqual(t.badPulls.map((p) => p.number), [256]);
});

test('a person\'s PR with the label, and an unlabelled bot PR, behave as before', () => {
  const doc = '#256 #7';
  const human = triageBotPulls([pr(7, { bot: false, ageDays: 30, labels: ['hold'] })], verdicts([[7, ['CI']]]), doc);
  assert.deepEqual(human, { stalePulls: [], badPulls: [], held: [], unrecorded: [] });
  // Unlabelled: stale only past seven days, red whatever its age — and a
  // record naming it changes nothing without the label.
  const t = triageBotPulls(
    [pr(256, { ageDays: 8 }), pr(300, { ageDays: 7 }), pr(301, { ageDays: 1 })],
    verdicts([[256, []], [300, []], [301, [], true]]),
    doc
  );
  assert.deepEqual(t.stalePulls.map((p) => p.number), [256]);
  assert.deepEqual(t.badPulls.map((p) => p.number), [301]);
  assert.deepEqual(t.held, []);
  assert.deepEqual(t.unrecorded, []);
});

test('the report lists held PRs in their own section and column, and reads healthy with only those', () => {
  const rows = [
    {
      repo: 'Surf-Tracker', kind: 'app', scheduled: [], stranded: [], stalePulls: [], stalePins: [],
      held: [{ number: 256, title: 'Bump @extractus/article-extractor', ageDays: 20.4, url: 'https://example.invalid/256', red: ['CI'], conflicted: false }],
    },
    { repo: 'pwa-kit', kind: 'kit', scheduled: [], stranded: [], stalePulls: [], stalePins: [] },
  ];
  assert.deepEqual(heldAcross(rows).map((h) => `${h.repo}#${h.number}`), ['Surf-Tracker#256']);
  const md = renderMarkdown('healthy', [], [], rows);
  assert.match(md, /### Held \(recorded in MAINTENANCE\.md\)/);
  assert.match(md, /- Surf-Tracker #256 "Bump @extractus\/article-extractor" — 20d old, red \(CI\) — https:\/\/example\.invalid\/256/);
  assert.match(md, /held bot PRs/);
  assert.match(md, /\| Surf-Tracker \| _none_ \| — \| — \| — \| — \| #256 \| — \|/);
  assert.match(md, /Every repo's last scheduled run succeeded/);
  assert.match(md, /but the ones held on purpose below/);
  assert.doesNotMatch(md, /### \d+ finding/);
  // An unrecorded hold shows in the column, marked.
  const bad = renderMarkdown('needs-attention', ['x'], [], [{ ...rows[1], unrecordedHolds: [12] }]);
  assert.match(bad, /#12 ✗ unrecorded/);
  assert.doesNotMatch(bad, /### Held/);
});

test('the monitor\'s whole import graph is node: builtins and files beside it', () => {
  // It runs without `npm ci` so that a broken lockfile cannot blind it. The
  // hold rule made it import a sibling tool; that tool's imports are held to
  // the same rule here, recursively, or the property is only as good as the
  // next edit to a file nobody thinks of as part of the monitor.
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(file, 'utf8');
    const specs = [
      ...src.matchAll(/^\s*(?:import|export)\s[^;]*?\sfrom\s+['"]([^'"]+)['"]/gm),
      ...src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm),
      ...src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
    ].map((m) => m[1]);
    for (const spec of specs) {
      if (spec.startsWith('node:')) continue;
      assert.ok(spec.startsWith('./') || spec.startsWith('../'), `${relative(ROOT, file)} imports "${spec}"`);
      const next = resolve(dirname(file), spec);
      assert.ok(!relative(join(ROOT, 'tools'), next).startsWith('..'), `${relative(ROOT, file)} reaches outside tools/: ${spec}`);
      walk(next);
    }
  };
  walk(SCRIPT);
  assert.ok(seen.has(join(ROOT, 'tools', 'maintenance-doc-check.mjs')), [...seen].join('\n'));
});

// End to end, in the stub: Surf-Tracker's real pair of holds.
const botPull = (number, title, ageDays, labels = [], user = { login: 'dependabot[bot]', type: 'Bot' }) => ({
  number, title, head: { ref: `dependabot/npm_and_yarn/pr-${number}`, sha: String(number).padStart(40, 'c') },
  user, created_at: new Date(Date.now() - ageDays * 86_400_000).toISOString(),
  html_url: `https://example.invalid/pull/${number}`, labels: labels.map((name) => ({ name })),
});
const maintenanceDocBody = (text) => ({ body: { content: Buffer.from(text).toString('base64'), encoding: 'base64' } });
const SURF = '/repos/jsvolos63/Surf-Tracker';
const SURF_DOC = `${SURF}/contents/MAINTENANCE.md`;
const RECORD = [
  '# Maintaining Surf-Tracker', '',
  '| **`@netlify/blobs`** (Dependabot #273) | 8.2.0 → 11.1.0 | **HOLD** | … |',
  '| **`@extractus/article-extractor`** (Dependabot #256) | 8.1.0 → 9.0.1 | **HOLD** | … |',
].join('\n');

function surfHolds({ labels = ['hold'], doc = maintenanceDocBody(RECORD), user } = {}) {
  const pulls = [
    botPull(256, 'Bump @extractus/article-extractor from 8.1.0 to 9.0.1', 20, labels, user),
    botPull(273, 'Bump @netlify/blobs from 8.2.0 to 11.1.0', 3, labels, user),
  ];
  return {
    [`${SURF}/pulls?`]: { body: pulls },
    [`${SURF}/pulls/`]: { body: { mergeable_state: 'clean' } },
    // Red by design: #256's gate test fails on 9.0.1.
    [`${SURF}/actions/runs?head_sha=`]: {
      body: { workflow_runs: [{ ...branchRun('ci.yml', 'pull_request', '2026-09-22T10:00:00Z', 'failure'), name: 'CI' }] },
    },
    ...(doc ? { [SURF_DOC]: doc } : {}),
  };
}
const docReads = (res) => res.requests.filter((r) => r.includes('/contents/MAINTENANCE.md'));

test('end to end: held and recorded exits 0, lists both as held, and reads MAINTENANCE.md once', () => {
  const res = runStubbed(surfHolds());
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.status, 'healthy');
  assert.deepEqual(out.findings, []);
  assert.deepEqual(
    out.held.map((h) => [h.repo, h.number, h.red]),
    [['Surf-Tracker', 256, ['CI']], ['Surf-Tracker', 273, ['CI']]]
  );
  assert.equal(out.held[0].title, 'Bump @extractus/article-extractor from 8.1.0 to 9.0.1');
  assert.equal(out.held[0].url, 'https://example.invalid/pull/256');
  assert.ok(out.held[0].ageDays > 19);
  // Once, for the one repo with a held PR, on its default branch.
  assert.deepEqual(docReads(res), [`${SURF_DOC}?ref=main`]);
  // The issue body carries the section.
  const md = runStubbed(surfHolds(), ['--markdown']);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /### Held \(recorded in MAINTENANCE\.md\)/);
  assert.match(md.stdout, /- Surf-Tracker #256 "Bump @extractus\/article-extractor from 8\.1\.0 to 9\.0\.1" — 20d old, red \(CI\)/);
  assert.match(md.stdout, /\| Surf-Tracker \|.*\| #256, #273 \|/);
});

test('end to end: a hold MAINTENANCE.md does not record is a finding, and mutes nothing', () => {
  const res = runStubbed(surfHolds({ doc: maintenanceDocBody(RECORD.replace(/#256/g, 'the extractor PR')) }));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  const lines = out.findings.filter((f) => f.startsWith('Surf-Tracker: bot PR #256'));
  assert.equal(lines.length, 3, lines.join('\n'));
  assert.ok(lines.some((f) => /held without a recorded reason/.test(f)));
  assert.ok(lines.some((f) => /is 20d old/.test(f)));
  assert.ok(lines.some((f) => /is red \(CI\)/.test(f)));
  // The recorded one is still held, and nothing about it is a finding.
  assert.deepEqual(out.held.map((h) => h.number), [273]);
  assert.ok(!out.findings.some((f) => f.includes('#273')), out.findings.join('\n'));
});

for (const status of [404, 403]) {
  test(`end to end: MAINTENANCE.md answering ${status} is could-not-check — exit 2 — and the label mutes nothing`, () => {
    const res = runStubbed(surfHolds({ doc: { status } }));
    assert.equal(res.status, 2, res.stdout + res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.status, 'could-not-check');
    const u = out.unchecked.filter((x) => x.startsWith('Surf-Tracker:'));
    assert.equal(u.length, 1, out.unchecked.join('\n'));
    assert.match(u[0], /#256, #273/);
    assert.match(u[0], /MAINTENANCE\.md/);
    assert.deepEqual(out.held, []);
    // Nothing confirmed the hold, so the PRs are judged as unlabelled…
    assert.ok(out.findings.some((f) => /^Surf-Tracker: bot PR #256 .* is 20d old/.test(f)), out.findings.join('\n'));
    // …and not accused of an unrecorded hold the monitor could not read.
    assert.ok(!out.findings.some((f) => /held without a recorded reason/.test(f)));
  });
}

test('end to end: a bot PR whose verdict cannot be read is could-not-check, and costs no other finding', () => {
  // Before the hold rule the stale findings were pushed ahead of the verdict
  // reads, so one PR's 5xx cost only its red/conflicted half. Triage needs the
  // verdicts first; a failed read must still not drop the stale finding, the
  // other PRs' verdicts, or a recorded hold.
  const pulls = [
    botPull(256, 'Bump @extractus/article-extractor from 8.1.0 to 9.0.1', 20),
    botPull(273, 'Bump @netlify/blobs from 8.2.0 to 11.1.0', 3),
    botPull(280, 'Bump undici', 2, ['hold']),
  ];
  const res = runStubbed({
    [`${SURF}/pulls?`]: { body: pulls },
    [`${SURF}/pulls/256`]: { status: 500 },
    [`${SURF}/pulls/`]: { body: { mergeable_state: 'dirty' } },
    [`${SURF}/actions/runs?head_sha=`]: { body: { workflow_runs: [] } },
    [SURF_DOC]: maintenanceDocBody('Held: #280, until undici 8 ships the fix.'),
  });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.status, 'could-not-check');
  assert.deepEqual(
    out.unchecked.filter((u) => u.startsWith('Surf-Tracker:')).map((u) => u.replace(/: \/repos.*/, '')),
    ['Surf-Tracker: bot PR #256']
  );
  const surf = out.findings.filter((f) => f.startsWith('Surf-Tracker:')).map((f) => f.replace(/ — https.*/, ''));
  assert.deepEqual(surf, [
    'Surf-Tracker: bot PR #256 "Bump @extractus/article-extractor from 8.1.0 to 9.0.1" is 20d old',
    'Surf-Tracker: bot PR #273 "Bump @netlify/blobs from 8.2.0 to 11.1.0" is conflicted',
  ]);
  assert.deepEqual(out.held.map((h) => [h.number, h.conflicted]), [[280, true]]);
});

test('end to end: a person\'s PR with the label is exactly as before — no read, no hold, no finding', () => {
  const user = { login: 'jsvolos63', type: 'User' };
  const labelled = runStubbed(surfHolds({ user, doc: null }));
  const bare = runStubbed(surfHolds({ user, labels: [], doc: null }));
  assert.equal(labelled.status, 0, labelled.stdout + labelled.stderr);
  assert.equal(labelled.stdout, bare.stdout);
  assert.deepEqual(labelled.requests, bare.requests);
  assert.deepEqual(docReads(labelled), []);
});

test('end to end: an unlabelled bot PR is reported as before, and costs no MAINTENANCE.md read', () => {
  const res = runStubbed(surfHolds({ labels: [], doc: null }));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out.held, []);
  assert.deepEqual(
    out.findings.filter((f) => f.startsWith('Surf-Tracker:')).map((f) => f.replace(/ — https.*/, '')),
    [
      'Surf-Tracker: bot PR #256 "Bump @extractus/article-extractor from 8.1.0 to 9.0.1" is 20d old',
      'Surf-Tracker: bot PR #256 "Bump @extractus/article-extractor from 8.1.0 to 9.0.1" is red (CI)',
      'Surf-Tracker: bot PR #273 "Bump @netlify/blobs from 8.2.0 to 11.1.0" is red (CI)',
    ]
  );
  assert.deepEqual(docReads(res), []);
});

// ── A dispatch of a scheduled workflow is the same automation, run by hand ──

test('a green dispatch NEWER than a red scheduled run clears it (the JFS-Sports 2026-09-28 report)', () => {
  // kit-pin-bump failed on schedule 09-21, was fixed and dispatched green on
  // 09-22; the 09-28 report still named the 09-21 failure.
  const now = Date.parse('2026-09-28T08:41:00Z');
  const rows = newestScheduledPerWorkflow(
    [branchRun('kit-pin-bump.yml', 'schedule', '2026-09-21T07:06:38Z', 'failure')],
    now,
    null,
    [branchRun('kit-pin-bump.yml', 'workflow_dispatch', '2026-09-22T21:53:17Z', 'success')]
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].conclusion, 'success');
  assert.equal(rows[0].event, 'workflow_dispatch');
  assert.equal(rows[0].startedAt, '2026-09-22T21:53:17Z');
});

test('an OLDER green dispatch never clears a newer red scheduled run, and a newer red one is reported', () => {
  const sched = [branchRun('kit-pin-bump.yml', 'schedule', '2026-09-28T06:41:00Z', 'failure')];
  const older = newestScheduledPerWorkflow(sched, NOW_FIXED, null, [
    branchRun('kit-pin-bump.yml', 'workflow_dispatch', '2026-09-22T21:53:17Z', 'success'),
  ]);
  assert.equal(older[0].conclusion, 'failure');
  assert.equal(older[0].event, 'schedule');
  const newerRed = newestScheduledPerWorkflow(
    [branchRun('kit-pin-bump.yml', 'schedule', '2026-09-28T06:41:00Z', 'success')],
    NOW_FIXED,
    null,
    [branchRun('kit-pin-bump.yml', 'workflow_dispatch', '2026-09-29T10:00:00Z', 'failure')]
  );
  assert.equal(newerRed[0].conclusion, 'failure');
  assert.equal(newerRed[0].event, 'workflow_dispatch');
});

test('a dispatch-only workflow is not a cron, and only dispatch events count as dispatches', () => {
  const rows = newestScheduledPerWorkflow(
    [branchRun('smoke.yml', 'schedule', '2026-09-28T06:00:00Z', 'success')],
    NOW_FIXED,
    null,
    [
      branchRun('build-met.yml', 'workflow_dispatch', '2026-09-29T10:00:00Z', 'failure'),
      branchRun('smoke.yml', 'push', '2026-09-29T10:00:00Z', 'failure'),
    ]
  );
  assert.deepEqual(rows.map((r) => [r.workflow, r.conclusion]), [['smoke.yml', 'success']]);
});

// ── Pin lag is judged against the repo's own last bump, not a commit count ──

test('a pin is stale only when it lacks a commit OLDER than the repo\'s last bump run', () => {
  const bumpStartedAt = '2026-10-01T06:41:00Z';
  assert.equal(pinVerdict({ behind: 0, bumpStartedAt }), 'current');
  // Art-Gallery- on 2026-10-01: two news-kit commits that landed after its
  // Monday bump — the cadence, not a failure, however many there are.
  assert.equal(pinVerdict({ behind: 7, oldestMissing: '2026-10-01T12:00:00Z', bumpStartedAt }), 'lagging');
  // A commit the bump's run could see and did not land.
  assert.equal(pinVerdict({ behind: 1, oldestMissing: '2026-09-30T18:00:00Z', bumpStartedAt }), 'stale');
});

test('with no bump run or no commit dates in view the old count rule still applies', () => {
  assert.equal(pinVerdict({ behind: 1 }), 'lagging');
  assert.equal(pinVerdict({ behind: 2 }), 'stale');
  assert.equal(pinVerdict({ behind: 2, bumpStartedAt: '2026-10-01T06:41:00Z' }), 'stale');
  assert.equal(pinVerdict({ behind: 2, oldestMissing: '2026-09-01T00:00:00Z' }), 'stale');
});

test('pinLag reads the distance and the oldest missing commit off a compare payload', () => {
  const at = (date) => ({ commit: { committer: { date } } });
  assert.deepEqual(
    pinLag({ ahead_by: 3, commits: [at('2026-09-30T10:00:00Z'), at('2026-09-29T09:00:00Z'), at('not a date'), {}] }),
    { behind: 3, oldestMissing: '2026-09-29T09:00:00Z' }
  );
  assert.deepEqual(pinLag({ ahead_by: 0, commits: [] }), { behind: 0, oldestMissing: null });
  assert.equal(pinLag(null), null);
  assert.equal(pinLag({ status: 'diverged' }), null);
  assert.equal(BUMP_WORKFLOW, 'kit-pin-bump.yml');
});

const KIT_PIN = 'b'.repeat(40);
const pinnedRepo = (repo, bumpStarted, missingDates) => ({
  [`/repos/jsvolos63/${repo}/contents/package.json`]: {
    body: {
      content: Buffer.from(JSON.stringify({ devDependencies: { '@jfs/news-kit': `github:jsvolos63/news-kit#${KIT_PIN}` } })).toString('base64'),
      encoding: 'base64',
    },
  },
  [`/repos/jsvolos63/${repo}/actions/runs?event=schedule`]: {
    body: { workflow_runs: [branchRun('kit-pin-bump.yml', 'schedule', bumpStarted, 'success')] },
  },
  [`/repos/jsvolos63/news-kit/compare/${KIT_PIN}...`]: {
    body: { ahead_by: missingDates.length, commits: missingDates.map((date) => ({ commit: { committer: { date } } })) },
  },
});

test('end to end: kit commits that landed after the repo\'s last bump are not a finding', () => {
  const res = runStubbed(pinnedRepo('market-monitor', '2026-10-01T06:41:00Z', ['2026-10-01T09:00:00Z', '2026-10-01T09:30:00Z']));
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(JSON.parse(res.stdout).findings, []);
});

test('end to end: a commit the last bump should have landed is a finding that says so', () => {
  const res = runStubbed(pinnedRepo('market-monitor', '2026-10-01T06:41:00Z', ['2026-09-30T18:00:00Z', '2026-10-01T09:00:00Z']));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out.findings, [
    'market-monitor: `@jfs/news-kit` pin bbbbbbb is 2 commits behind news-kit\'s default branch, missing a commit ' +
      'from 2026-09-30 that its kit-pin bump of 2026-10-01 should have landed',
  ]);
  assert.deepEqual(out.repos.find((r) => r.repo === 'market-monitor').stalePins, [{ kit: 'news-kit', sha: 'bbbbbbb', behind: 2 }]);
});

test('end to end: a red scheduled bump fixed by a later green dispatch reads healthy', () => {
  const res = runStubbed({
    '/repos/jsvolos63/JFS-Sports/actions/runs?event=schedule': {
      body: { workflow_runs: [branchRun('kit-pin-bump.yml', 'schedule', '2026-09-21T07:06:38Z', 'failure')] },
    },
    '/repos/jsvolos63/JFS-Sports/actions/runs?branch=main&event=workflow_dispatch': {
      body: { workflow_runs: [branchRun('kit-pin-bump.yml', 'workflow_dispatch', '2026-09-22T21:53:17Z', 'success')] },
    },
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const row = JSON.parse(res.stdout).repos.find((r) => r.repo === 'JFS-Sports');
  assert.deepEqual(row.scheduled.map((r) => [r.workflow, r.conclusion, r.event]), [['kit-pin-bump.yml', 'success', 'workflow_dispatch']]);
});

test('the report marks a scheduled workflow whose newest run was a dispatch', () => {
  const md = renderMarkdown('healthy', [], [], [
    {
      repo: 'JFS-Sports', kind: 'app', stranded: [], stalePulls: [], stalePins: [],
      scheduled: [{ workflow: 'kit-pin-bump.yml', conclusion: 'success', event: 'workflow_dispatch', ageDays: 6 }],
    },
  ]);
  assert.match(md, /\| JFS-Sports \| kit-pin-bump ✓ \(dispatch\) \|/);
});

// End to end: a finished PR nobody merged. market-monitor #479 sat green and
// mergeable for three days (2026-11-02 to 11-05) before anything said so.
const WEATHER = '/repos/jsvolos63/Weather';
function readyPr({ user = { login: 'jsvolos63', type: 'User' }, labels = [], greenHoursAgo = 30, ageDays = 3, doc = null } = {}) {
  const done = new Date(Date.now() - greenHoursAgo * 3_600_000).toISOString();
  return {
    [`${WEATHER}/pulls?`]: {
      body: [{
        number: 479, title: 'Remove the AI ANALYSIS button', head: { ref: 'remove-ai', sha: 'c'.repeat(40) }, user,
        created_at: new Date(Date.now() - ageDays * 86_400_000).toISOString(), html_url: 'https://example.invalid/479',
        labels: labels.map((name) => ({ name })),
      }],
    },
    [`${WEATHER}/pulls/479`]: { body: { mergeable_state: 'clean' } },
    [`${WEATHER}/actions/runs?head_sha=`]: {
      body: { workflow_runs: [{ ...branchRun('ci.yml', 'pull_request', done, 'success'), name: 'CI', updated_at: done }] },
    },
    ...(doc ? { [`${WEATHER}/contents/MAINTENANCE.md`]: doc } : {}),
  };
}

test('end to end: a person\'s PR green and mergeable for a day is reported, and a fresh one is not', () => {
  const res = runStubbed(readyPr());
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out.findingKeys, ['Weather|ready-pr|479']);
  assert.match(out.findings[0], /^Weather: PR #479 "Remove the AI ANALYSIS button" has been green and mergeable for 30h and is still open/);
  assert.doesNotMatch(out.findings[0], /a bot PR/);
  const fresh = runStubbed(readyPr({ greenHoursAgo: 2 }));
  assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
  // A person's PR that is not ready costs no MAINTENANCE.md read, label or not.
  const labelledFresh = runStubbed(readyPr({ greenHoursAgo: 2, labels: ['hold'] }));
  assert.equal(labelledFresh.requests.filter((r) => r.includes('/contents/MAINTENANCE.md')).length, 0);
});

test('end to end: a ready PR held on the record is quiet, and the record is read once', () => {
  const res = runStubbed(readyPr({ labels: ['hold'], doc: maintenanceDocBody('Holding #479 for the owner.') }));
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(res.requests.filter((r) => r.includes('/contents/MAINTENANCE.md')).length, 1);
  const unrecorded = runStubbed(readyPr({ labels: ['hold'], doc: maintenanceDocBody('Nothing held here.') }));
  assert.equal(unrecorded.status, 1, 'a label with no record behind it mutes nothing');
});

test('end to end: a green bot PR a week old is reported as ready, not again as stale', () => {
  const res = runStubbed(readyPr({ user: { login: 'github-actions[bot]', type: 'Bot' }, ageDays: 8 }));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out.findingKeys, ['Weather|ready-pr|479']);
  assert.match(out.findings[0], /a bot PR: when its own merge is refused, a session or the owner merges it/);
});

test('end to end: the issue body carries a fingerprint that the ages in the findings do not move', () => {
  const a = runStubbed(readyPr({ greenHoursAgo: 30 }), ['--markdown']);
  const b = runStubbed(readyPr({ greenHoursAgo: 50 }), ['--markdown']);
  const fp = (out) => (/<!-- liveness-fingerprint: ([0-9a-f]{16}) -->/.exec(out) || [])[1];
  assert.ok(fp(a.stdout), a.stdout);
  assert.notEqual(a.stdout, b.stdout, 'the wording moved (30h, 50h)');
  assert.equal(fp(a.stdout), fp(b.stdout), 'the fingerprint did not');
  assert.match(a.stdout, /\| green, left open \|/);
  assert.match(a.stdout, /\| Weather \|.*\| #479 \|/);
  const quiet = runStubbed({}, ['--markdown']);
  assert.notEqual(fp(quiet.stdout), fp(a.stdout));
});

// ---------------------------------------------------------------------------
// Question 5: are any repo's Dependabot alerts switched off? Seven were
// (2026-12-25), and nothing said so. The token has no permission to read
// alerts and is not asked to: with the same token GitHub answered 403 for all
// fifteen repos, "Dependabot alerts are disabled for this repository." for
// exactly the seven, "Resource not accessible by integration" for the rest.

const alertsAt = (repo, status, message) => ({ [`/repos/jsvolos63/${repo}/dependabot/alerts`]: { status, body: message ? { message, status: String(status) } : [] } });
const ALERTS_OFF = 'Dependabot alerts are disabled for this repository.';

test('one refusal of the alerts endpoint says off, the other says not off, and nothing else is an answer', () => {
  assert.equal(alertsVerdict(200), 'on');
  assert.equal(alertsVerdict(403, ALERTS_OFF), 'off');
  assert.equal(alertsVerdict(403, 'Resource not accessible by integration'), 'not-off');
  assert.equal(alertsVerdict(403, 'Resource not accessible by personal access token'), 'not-off');
  for (const [status, message] of [
    [403, 'API rate limit exceeded for user ID 1.'], [403, ''], [401, 'Bad credentials'], [404, 'Not Found'], [500, ''],
    [404, 'Resource not accessible by integration'],
  ]) assert.equal(alertsVerdict(status, message), null, `${status} ${message}`);
});

test('end to end: a repo with its alerts off is a finding, one the token may not read is not', () => {
  const res = runStubbed({ ...alertsAt('news-kit', 403, ALERTS_OFF), ...alertsAt('Weather', 200) });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepEqual(out.findingKeys, ['news-kit|alerts-off']);
  assert.match(out.findings[0], /^news-kit: Dependabot alerts are switched OFF/);
  assert.deepEqual(out.unchecked, []);
  const state = (repo) => out.repos.find((r) => r.repo === repo).alerts;
  assert.deepEqual([state('news-kit'), state('Weather'), state('pwa-kit')], ['off', 'on', 'not-off']);
  // Asked once per repo, of every repo.
  assert.equal(res.requests.filter((r) => r.endsWith('/dependabot/alerts?per_page=1')).length, out.repos.length);

  const md = runStubbed({ ...alertsAt('news-kit', 403, ALERTS_OFF), ...alertsAt('Weather', 200) }, ['--markdown']).stdout;
  assert.match(md, /\| Dependabot alerts \| unreleased workflows \|\n/);
  assert.match(md, /^\| news-kit \|.*\| ✗ off \| — \|$/m);
  assert.match(md, /^\| Weather \|.*\| on \| — \|$/m);
  assert.match(md, /^\| pwa-kit \|.*\| not off \| — \|$/m);
  assert.match(md, /`not off` under Dependabot alerts: the token may not read the alerts/, 'what it could not see is said');
});

test('end to end: any other failure of the alerts endpoint is could-not-check, and costs no other question', () => {
  for (const [status, message] of [[403, 'API rate limit exceeded'], [404, 'Not Found'], [500, '']]) {
    const res = runStubbed({ ...RED_MAIN, ...alertsAt('Weather', status, message) });
    assert.equal(res.status, 2, res.stdout + res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.unchecked.length, 1, out.unchecked.join('\n'));
    // With GitHub's own words: this question is decided by its sentences.
    assert.ok(out.unchecked[0].endsWith(message ? `: HTTP ${status} (${message})` : `: HTTP ${status}`), out.unchecked[0]);
    assert.match(out.unchecked[0], /^Weather: Dependabot alerts: /);
    assert.deepEqual(out.findingKeys, ['Weather|red-on-default|ci.yml|failure']);
  }
});

// ---------------------------------------------------------------------------
// Question 6: a workflow consumers call, changed here and never released.
// Every consumer pins a release (since 2026-11-13), .github/ is outside the
// version guard on purpose, and only a new version is tagged — so a merged
// workflow fix with no version bump reaches nobody.

test('the consumer-facing workflow list is exactly the reusable workflows on disk', () => {
  const dir = join(ROOT, '.github', 'workflows');
  // `on:` may be one name, a list of names or a mapping.
  const events = (on) => (typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on ?? {}));
  const reusable = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))
    .filter((f) => events(parse(readFileSync(join(dir, f), 'utf8')).on).includes('workflow_call'))
    .map((f) => `.github/workflows/${f}`).sort();
  assert.ok(reusable.length >= 4, reusable.join(', '));
  assert.deepEqual([...CONSUMER_WORKFLOWS].sort(), reusable);
});

test('the newest tag is the highest version, not the last in the list', () => {
  const refs = (...names) => names.map((n) => ({ ref: `refs/tags/${n}` }));
  assert.equal(newestVersionTag(refs('v0.10.0', 'v0.24.0', 'v0.9.0')), 'v0.24.0');
  assert.equal(newestVersionTag(refs('v1.0.0', 'v0.24.10', 'v0.24.9')), 'v1.0.0');
  assert.equal(newestVersionTag(refs('v0.24.10', 'v0.24.9')), 'v0.24.10');
  assert.equal(newestVersionTag(refs('v9.0.0-rc.1', 'version-2', 'v0.1.0')), 'v0.1.0', 'only a plain vX.Y.Z is a release');
  assert.equal(newestVersionTag([]), null);
});

const PIN_LINE = (sha, v) => `    uses: jsvolos63/vendor-cli/.github/workflows/release.yml@${sha.repeat(40)} # v${v}`;
const PIN_PATCH = `@@ -631,7 +631,7 @@ jobs:\n       contents: write\n-${PIN_LINE('4', '0.22.7')}\n+${PIN_LINE('f', '0.24.0')}\n     with:`;

test('only what a consumer calls counts, and the bump\'s own rolling release pin does not', () => {
  const f = (filename, patch = '@@ -1 +1 @@\n-a\n+b') => ({ filename, patch });
  assert.deepEqual(consumerFacing([
    f('.github/workflows/test.yml'), f('.github/workflows/release-self.yml'), f('.github/workflows/family-liveness.yml'),
    f('.github/dependabot.yml'), f('index.mjs'), f('package-lock.json'), f('.github/workflows/kit-pin-bump.yml', PIN_PATCH),
  ]), []);
  assert.deepEqual(consumerFacing([
    f('.github/workflows/release.yml'), f('.github/actions/land-bot-pr/action.yml'), f('.github/actions/new-one/run.sh'),
  ]), ['.github/workflows/release.yml', '.github/actions/land-bot-pr/action.yml', '.github/actions/new-one/run.sh']);
  const KPB = '.github/workflows/kit-pin-bump.yml';
  assert.deepEqual(consumerFacing([f(KPB, `${PIN_PATCH}\n+      extra: true`)]), [KPB], 'the pin and something else is something else');
  assert.deepEqual(consumerFacing([f(KPB, PIN_PATCH.replace('release.yml@f', 'family-ci.yml@f'))]), [KPB]);
  assert.deepEqual(consumerFacing([{ filename: KPB }]), [KPB], 'no patch to read is no reason to ignore it');
  assert.deepEqual(consumerFacing([f('.github/workflows/release.yml', PIN_PATCH)]), ['.github/workflows/release.yml'], 'the exception is that file\'s alone');
});

const VC = '/repos/jsvolos63/vendor-cli';
const DMERGE = '.github/workflows/dependabot-merge.yml';
/** vendor-cli with unreleased commits, oldest first: [ageDays, files]. `net`
 *  is what the compare payload lists: each file once. */
function unreleased(commits, net = [...new Map(commits.flatMap(([, files]) => files.map((f) => [f.filename, f]))).values()]) {
  const sha = (i) => String(i + 1).repeat(40);
  return {
    [`${VC}/compare/v0.24.0...main`]: { body: { status: 'ahead', files: net, commits: commits.map((_, i) => ({ sha: sha(i) })) } },
    ...Object.fromEntries(commits.map(([age, files], i) => [`${VC}/commits/${sha(i)}`, {
      body: { sha: sha(i), files, commit: { committer: { date: new Date(Date.now() - age * 86_400_000).toISOString() } } },
    }])),
  };
}
const edit = (filename, patch = '@@ -1 +1 @@\n-a\n+b') => ({ filename, patch });

test('end to end: a workflow change older than three days with no release is a finding, by its oldest commit', () => {
  const res = runStubbed(unreleased([
    [30, [edit('.github/workflows/test.yml')]],
    [20, [edit('.github/workflows/kit-pin-bump.yml', PIN_PATCH), edit('package-lock.json')]],
    [5, [edit(DMERGE)]],
    [1, [edit(DMERGE), edit('.github/actions/land-bot-pr/action.yml')]],
  ]));
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const out = JSON.parse(res.stdout);
  // test.yml is nobody else's and the self-pin rolls by itself: neither is
  // named (and neither starts the clock: the next test).
  assert.deepEqual(out.findingKeys, ['vendor-cli|unreleased|dependabot-merge.yml,.github/actions/land-bot-pr/action.yml']);
  assert.match(out.findings[0], /^vendor-cli: `dependabot-merge\.yml`, `\.github\/actions\/land-bot-pr\/action\.yml` changed on main, the oldest change 5d ago, and v0\.24\.0 is still the newest release/);
  // Read commit by commit only as far as the first that answers.
  assert.deepEqual(res.requests.filter((r) => r.startsWith(`${VC}/commits/`)).length, 3);
});

test('end to end: the clock starts at the oldest commit that changed a file still unreleased, and at no other', () => {
  const KPB = '.github/workflows/kit-pin-bump.yml';
  // Dependabot rolled the self-pin long ago; the real edit of that file is new.
  const pinFirst = runStubbed(unreleased([[40, [edit(KPB, PIN_PATCH)]], [1, [edit(KPB)]]]));
  assert.equal(pinFirst.status, 0, pinFirst.stdout + pinFirst.stderr);
  // release.yml was changed and changed back; dependabot-merge.yml is new.
  const taken = edit('.github/workflows/release.yml');
  const takenBack = runStubbed(unreleased([[40, [taken]], [39, [taken]], [1, [edit(DMERGE)]]], [edit(DMERGE)]));
  assert.equal(takenBack.status, 0, takenBack.stdout + takenBack.stderr);
  // A file that differs and that no listed commit changed has no age, which
  // is a failure to look and not a young change.
  const nobody = runStubbed(unreleased([[9, [edit('index.mjs')]]], [edit(DMERGE)]));
  assert.equal(nobody.status, 2, nobody.stdout + nobody.stderr);
  assert.match(JSON.parse(nobody.stdout).unchecked[0], /^vendor-cli: unreleased workflows: .*no commit since it changed them$/);
});

test('end to end: the same change under three days old is in the table and not a finding', () => {
  assert.equal(UNRELEASED_WORKFLOW_DAYS, 3);
  const fresh = unreleased([[2.9, [edit(DMERGE)]]]);
  const res = runStubbed(fresh);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const md = runStubbed(fresh, ['--markdown']).stdout;
  assert.match(md, /^\| vendor-cli \|.*\| dependabot-merge\.yml \|$/m);
  // The healthy sentence above that row must not deny it.
  for (const text of [md, runStubbed(fresh, []).stdout]) {
    assert.match(text, /no workflow change here has waited more than 3 days for a release\./);
    assert.doesNotMatch(text, /no workflow change( here is)? waiting for a release/);
  }
  assert.equal(runStubbed(unreleased([[3.1, [edit(DMERGE)]]])).status, 1);
});

test('end to end: main ahead of the release by its own pin alone asks for nothing (main at a080e9b)', () => {
  const res = runStubbed(unreleased([
    [40, [edit('package-lock.json')]],
    [40, [edit('package.json'), edit('package-lock.json')]],
    [40, [edit('.github/workflows/kit-pin-bump.yml', PIN_PATCH)]],
  ]));
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(res.requests.filter((r) => r.startsWith(`${VC}/commits/`)).length, 0, 'and costs no per-commit read');
  // A change taken back before the release is not in the net difference.
  assert.equal(runStubbed(unreleased([[9, [edit(DMERGE)]], [8, [edit(DMERGE)]]], [])).status, 0);
});

test('end to end: question 6 is asked of vendor-cli alone, and a failure to read it is could-not-check', () => {
  const quiet = runStubbed({});
  assert.deepEqual(quiet.requests.filter((r) => /matching-refs\/tags|\/compare\//.test(r)), [`${VC}/git/matching-refs/tags/v`, `${VC}/compare/v0.24.0...main`]);
  for (const broken of [
    { [`${VC}/git/matching-refs/tags/v`]: { body: [] } },
    { [`${VC}/compare/`]: { status: 500 } },
    { [`${VC}/commits/`]: { status: 403 }, ...unreleased([[5, [edit(DMERGE)]]]) },
  ]) {
    const res = runStubbed(broken);
    assert.equal(res.status, 2, res.stdout + res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.unchecked.length, 1);
    assert.match(out.unchecked[0], /^vendor-cli: unreleased workflows: /);
  }
});

test('end to end: the two new findings move the fingerprint once, and their ages do not', () => {
  const fp = (o) => JSON.parse(runStubbed(o).stdout).fingerprint;
  const at = (age) => fp(unreleased([[age, [edit(DMERGE)]]]));
  assert.equal(at(5), at(12));
  assert.notEqual(at(5), fp({}));
  assert.notEqual(fp(alertsAt('news-kit', 403, ALERTS_OFF)), fp({}));
  assert.notEqual(fp(alertsAt('news-kit', 403, ALERTS_OFF)), fp(alertsAt('pwa-kit', 403, ALERTS_OFF)));
});
