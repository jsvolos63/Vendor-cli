#!/usr/bin/env node
// Is the family's own automation still running?
//
// WHY THIS EXISTS
// ---------------
// Four reusable workflows in this repo carry the upkeep of fifteen repos, and
// that is what makes the family maintainable with the owner away. It also makes
// a silent failure IN that automation the highest-severity failure mode in the
// whole system — and until this script, nothing watched it.
//
// A scheduled `workflow_run` that fails produces no issue, no comment and no
// message anyone reads. It leaves a red mark on a page nobody opens. Measured
// on 2026-09-22: the weekly kit-pin bump had failed on EVERY scheduled run for
// four to five weeks in four of thirteen repos, from two unrelated causes, with
// no signal of any kind.
//
//   - pwa-kit, fetch-kit and Netlify-kit had each resolved the new pins,
//     re-vendored, committed and PUSHED `auto/kit-pin-bump` — and then could
//     not open a pull request ("GitHub Actions is not permitted to create or
//     approve pull requests", a per-repo setting). Correct work, delivered
//     nowhere, three times over, for five weeks.
//   - JFS-Sports died 16 seconds in, before the PR step, because
//     kit-pin-bump.yml did not export GITHUB_TOKEN to its check step while
//     family-ci.yml did, so the same check-command passed in CI and failed in
//     the bump. Its @jfs pins sat behind every sibling's the whole time.
//
// One patch release of the vendoring generator went unvendored family-wide as a
// result, which matters more than it sounds: each kit's vendor shim resolves the
// CLI from INSIDE the kit, so a stale pin there means every consumer re-vendors
// through a stale generator. CLAUDE.md already records this class of failure
// happening once before, being fixed at the source, and it recurred anyway by a
// different mechanism. A fix is not a monitor.
//
// So this asks the four questions the family maintenance protocol's weekly
// cadence asks, mechanically, across every repo at once, and two more (5 and
// 6) that the 2026-12-25 review found nobody asking:
//
//   1. Did each repo's last SCHEDULED run of each workflow succeed? (Not "is
//      main green" — a scheduled run fails on its own page. A dispatch of the
//      same workflow on the default branch, newer than that run, decides
//      instead: it is the same automation run by hand.) And, beside it,
//      is the newest non-scheduled run of any workflow on the default branch
//      red? That second half is the failure THIS repo causes: a release here
//      with an edited canonical text reddens each consumer's CI as its
//      `uses:` pin rolls (every consumer at once, before the pins of
//      2026-11-13), and a monitor that read only scheduled runs could not
//      see it.
//   2. Is there a stranded `auto/*` branch: commits pushed, no pull request?
//   3. Are the @jfs/* pins actually current against each kit's default branch?
//      Judged against the repo's own last bump, not a commit count: a pin is
//      stale when it lacks a kit commit older than that run (pinVerdict), so a
//      repo on a longer cadence (market-monitor bumps monthly) is not reported
//      for the commits that landed since.
//   4. Is any bot pull request stale, red, or conflicted? (Red is the other
//      place a canonical-text edit shows first: every open Dependabot PR's
//      CI fails its conventions check, and a red PR is one
//      dependabot-merge.yml will never land.) And is ANY open PR, bot or
//      person, green and mergeable on its head for over READY_PR_HOURS and
//      still open (readyPulls)? That is finished work nobody landed: a
//      session that ended before its merge (market-monitor #479, three days,
//      2026-11-02 to 11-05), or a bot PR whose own merge was refused.
//   5. Are any repo's Dependabot alerts switched off (alertsState)? With them
//      off a new advisory gets no security PR: seven repos had them off, and
//      five of those had no green CI run from 1 to 24 December, when a session
//      moved the packages their audit gate was red on.
//   6. In vendor-cli alone: has a workflow or action consumers call through a
//      pin been changed on main, and not released, for over
//      UNRELEASED_WORKFLOW_DAYS (unreleasedWorkflows)? Every consumer pins a
//      release, so a change merged with no version bump reaches nobody, and
//      reads as delivered.
//
// It runs daily, and the report ends in a fingerprint of its findings
// (findingsFingerprint: stable keys, not the wording, which carries ages), so
// family-liveness.yml comments on the issue only when the findings change or
// a week has passed.
//
// A BOT PR HELD ON PURPOSE is not a finding for question 4 — but only on two
// conditions at once, and never on a label alone. Some bot PRs are left open
// deliberately: a major the protocol's triage said to hold, with the decision
// and the condition that would lift it recorded in the repo's MAINTENANCE.md
// (Surf-Tracker's @extractus/article-extractor 9.x, red BY DESIGN because
// the gate test written for it fails on 9.0.1, is the model). Reported every
// Monday for ever, such a PR keeps this run red with nothing to do, and an
// alarm that is always on trains everyone to stop reading it. So an open bot
// PR carrying the label `hold` is listed under "Held" instead of reported,
// WHEN the repo's MAINTENANCE.md — read on the default branch, only in a repo
// that has such a PR, once — names it as `#<number>` in its repo-specific
// half. A `hold` label the file does not back is itself a finding, and the PR
// is judged as if it carried no label; a MAINTENANCE.md that is missing or
// unreadable is could-not-check, and mutes nothing either. The label is how a
// session SAYS a PR is held; the record is what the monitor checks.
//
// DEPENDENCY-FREE, and the workflow runs it WITHOUT `npm ci`, for the same
// reason Surf-Tracker's health check is: a broken lockfile or a bad install
// must never be able to blind the monitor. It needs only the global fetch
// (Node >= 18); the workflow runs it on the Node this repo's .nvmrc names.
//
// EXIT CODES — the distinction is the point
// -----------------------------------------
//   0  healthy: every automation's last scheduled run succeeded, no default
//      branch is red, no bot PR is stale, red or conflicted (a HELD one, with
//      its record, is listed rather than counted), nothing stranded, no
//      repo's alerts known to be off, no workflow change that has waited more
//      than UNRELEASED_WORKFLOW_DAYS for a release
//   1  something needs a session
//   2  COULD NOT CHECK (no token, insufficient scope, API or network failure)
//
// 2 is separate from 0 deliberately, and from 1 as well. "The monitor could not
// look" must never be reportable as "the automation is fine" — that is the one
// failure mode that would make this worse than nothing, and it is the mistake
// the family's own protocol names under "do not let a check pass quietly".
//
// USAGE
// -----
//   FAMILY_READ_TOKEN=<pat> node tools/family-liveness.mjs
//   FAMILY_READ_TOKEN=<pat> node tools/family-liveness.mjs --json
//   node tools/family-liveness.mjs --markdown      # the issue body
//
// The token needs READ access to every repo below (contents + actions +
// pull-requests). A repo-scoped GITHUB_TOKEN cannot see its siblings, so this
// is the one job in the family that needs a PAT; without one it exits 2 rather
// than reporting a comfortable nothing.
//
// EVERY CALL STAYS INSIDE THAT SCOPE, so a 403 is a failure to look, exit 2.
// The one exception is question 5's endpoint, whose permission (Dependabot
// alerts: read) the token is not asked for, because GitHub's refusal still
// answers the question. Measured 2026-12-25 with a GitHub App's token without
// the permission, all fifteen repos: "Dependabot alerts are disabled for this
// repository." for exactly the seven with alerts off, "Resource not
// accessible by integration" for the eight with them on. So that second 403
// is read as "not disabled, as far as this token can see": no finding, no
// could-not-check, and `not off` in the table, never `on`. Any other failure
// there is could-not-check like the rest. FAMILY_READ_TOKEN is a personal
// token and had not asked this endpoint when that was measured: were GitHub to
// refuse it before looking at the switch, every repo would read `not off` and
// none would ever be a finding (MAINTENANCE.md, "What nothing watches", says
// what the first report must show).

// A sibling tool, not a dependency: the one definition of MAINTENANCE.md's
// repo-specific half, and of "was this file run as the script". It imports
// only `node:` modules, and test/family-liveness.test.mjs holds this script's
// whole import graph to that, so the no-install property below survives the
// reuse.
import { createHash } from 'node:crypto';
import { splitDoc, invokedAsScript } from './maintenance-doc-check.mjs';

const OWNER = 'jsvolos63';

// The family. Adding a repo to the family means adding a line here — there is
// no discovery step on purpose: an enumerated list is reviewable in a diff, and
// a repo that silently drops out of a discovered list is exactly the kind of
// gap this script exists to catch. `kits` are the repos other repos pin.
const REPOS = [
  { repo: 'JFS-Sports', kind: 'app' },
  { repo: 'John-s-News', kind: 'app' },
  { repo: 'market-monitor', kind: 'app' },
  { repo: 'Surf-Tracker', kind: 'app' },
  { repo: 'Art-Gallery-', kind: 'app' },
  { repo: 'Weather', kind: 'app' },
  { repo: 'FlightCheck', kind: 'app' },
  { repo: 'BearsMockDraft', kind: 'app' },
  { repo: 'Zepbound-', kind: 'app' },
  // availability joined the family on 2026-10-16 and ran outside this list until
  // 2026-11-06. In that time its monthly kit-pin bump failed three times on a
  // missing script and once (2026-11-02) on the per-repo "Actions may not create
  // pull requests" setting, leaving auto/kit-pin-bump stranded, and nothing here
  // looked. It carries no MAINTENANCE.md, so a `hold` label there is
  // could-not-check, which is the intended answer.
  { repo: 'availability', kind: 'app' },
  { repo: 'news-kit', kind: 'kit' },
  { repo: 'pwa-kit', kind: 'kit' },
  { repo: 'Netlify-kit', kind: 'kit' },
  { repo: 'fetch-kit', kind: 'kit' },
  { repo: 'vendor-cli', kind: 'kit' },
];

// A pin spec is `github:jsvolos63/<repo>#<sha>` or `<repo>#<sha>`; the package
// name maps to the repo that owns it. Names differ in case from the repo names.
const KIT_REPO_BY_PACKAGE = {
  '@jfs/news-kit': 'news-kit',
  '@jfs/pwa-kit': 'pwa-kit',
  '@jfs/netlify-kit': 'Netlify-kit',
  '@jfs/fetch-kit': 'fetch-kit',
  '@jfs/vendor-cli': 'vendor-cli',
};

const STALE_PR_DAYS = 7;

// A PR green on its head and mergeable for this long, and still open, is work
// someone finished and nobody landed (market-monitor #479 sat three days that
// way, 2026-11-02 to 11-05, with the owner's decision already made).
export const READY_PR_HOURS = 24;

// What a consumer calls through a pinned `uses:`: the reusable workflows (the
// ones with `workflow_call`; test/family-liveness.test.mjs holds this list to
// the files on disk) and every shared action. This repo's own test.yml, its
// self-callers and its dependabot.yml reach nobody else.
export const CONSUMER_WORKFLOWS = [
  '.github/workflows/dependabot-merge.yml',
  '.github/workflows/family-ci.yml',
  '.github/workflows/kit-pin-bump.yml',
  '.github/workflows/release.yml',
];
const CONSUMER_ACTIONS = '.github/actions/';

// How long a change to one of those may wait on main for a release.
export const UNRELEASED_WORKFLOW_DAYS = 3;

// The label a session puts on a bot PR it is holding on purpose. It mutes
// nothing by itself: see isHeldLabel / recordsPull / triageBotPulls.
export const HOLD_LABEL = 'hold';

// The conclusions that mean "this failed". `cancelled` and `skipped` are not
// in it: a concurrency group cancels superseded runs by design, and the
// family's workflow_run callers skip on every run that is not theirs to act
// on (Dependabot merge on a human's PR, Release on a feature branch).
const RED = new Set(['failure', 'timed_out', 'startup_failure']);
export const isRed = (conclusion) => RED.has(conclusion);

const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const MD_OUT = argv.includes('--markdown');
const TOKEN = process.env.FAMILY_READ_TOKEN || process.env.GH_TOKEN || '';

// `now` is read once so every age in one report is measured from one instant.
const NOW = Date.now();
const days = (iso) => (NOW - Date.parse(iso)) / 86_400_000;

class CouldNotCheck extends Error {}

async function request(path) {
  try {
    return await fetch(`https://api.github.com${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${TOKEN}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'jfs-family-liveness',
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    // A network failure is never a finding about the automation — it is a
    // failure to observe it, which is a different exit code.
    throw new CouldNotCheck(`${path}: ${e.name === 'TimeoutError' ? 'timed out' : e.message}`);
  }
}

async function api(path, { allow404 = false } = {}) {
  const res = await request(path);
  if (res.status === 404 && allow404) return null;
  if (res.status === 401 || res.status === 403) {
    throw new CouldNotCheck(
      `${path}: HTTP ${res.status} — FAMILY_READ_TOKEN is missing, expired, or lacks read scope on ${OWNER}`
    );
  }
  if (!res.ok) throw new CouldNotCheck(`${path}: HTTP ${res.status}`);
  try {
    return await res.json();
  } catch (e) {
    throw new CouldNotCheck(`${path}: unparseable response (${e.message})`);
  }
}

/** The newest run of each SCHEDULED workflow. A repo's cron jobs each fail on
 *  their own page, so the per-workflow newest is the only view that finds a job
 *  that has been failing for a month while every other workflow is green.
 *
 *  `dispatched`, when given, is the repo's workflow_dispatch runs on its
 *  default branch. A dispatch of a scheduled workflow is the same automation
 *  run by hand — the protocol's own remedy for a red bump is "fix it, dispatch
 *  it" — so a dispatch NEWER than the last scheduled run decides, green or red.
 *  Without it a fixed cron stayed reported until its next tick: JFS-Sports'
 *  kit-pin-bump failed on schedule on 2026-09-21, was fixed and dispatched
 *  green on 09-22, and the Monday 09-28 report still named the 09-21 failure.
 *  Only workflows with a scheduled run in view are judged here; a
 *  dispatch-only workflow is not a cron, and the default-branch view covers it.
 *
 *  `existing`, when given, is the set of workflow paths the repo still has. A
 *  retired workflow's last run never ages out of the runs list, so without it
 *  a cron deleted after one failure is reported every week for ever —
 *  BearsMockDraft's refresh-news.yml was, 98 days after its file was gone. */
export function newestScheduledPerWorkflow(workflowRuns, now = NOW, existing = null, dispatched = []) {
  const newest = new Map();
  const consider = (run) => {
    // An in-progress run says nothing yet; taking it as the newest would hide
    // the failed run behind it, which is the whole signal.
    if (run.status !== 'completed') return;
    if (existing && !existing.has(run.path)) return;
    const key = run.path || run.name;
    const prev = newest.get(key);
    if (!prev || Date.parse(run.run_started_at) > Date.parse(prev.run_started_at)) newest.set(key, run);
  };
  for (const run of workflowRuns || []) consider(run);
  const crons = new Set(newest.keys());
  for (const run of dispatched || []) {
    if (run.event === 'workflow_dispatch' && crons.has(run.path || run.name)) consider(run);
  }
  return [...newest.values()].map((r) => ({
    workflow: (r.path || '').replace('.github/workflows/', '') || r.name,
    conclusion: r.conclusion,
    event: r.event || 'schedule',
    startedAt: r.run_started_at,
    ageDays: (now - Date.parse(r.run_started_at)) / 86_400_000,
    url: r.html_url,
  }));
}

// The family's pin-bump workflow, by the file name every caller uses.
export const BUMP_WORKFLOW = 'kit-pin-bump.yml';

/** Is a pin that sits `behind` commits behind its kit's HEAD a finding?
 *
 *  Judged against the repo's own bump, not against a commit count: a pin is
 *  STALE when it lacks a kit commit older than the start of the repo's newest
 *  kit-pin-bump run, because that run resolved the kit's HEAD after the commit
 *  existed and still did not land it. A commit newer than that run is the
 *  cadence, not a failure, however many there are. The count rule this
 *  replaces (> 1 behind) assumed every repo bumps weekly, so it would report
 *  market-monitor — monthly since 2026-09-30, for its Netlify deploy credits —
 *  whenever two kit commits landed between its runs, and on 2026-10-01 it
 *  reported Art-Gallery-'s
 *  news-kit pin two commits behind for commits that landed AFTER its Monday
 *  bump. The run's conclusion does not matter here: a red bump is question
 *  1's finding, and its stale pins are the consequence, reported beside it.
 *
 *  `oldestMissing` is the committer date of the oldest commit the pin lacks
 *  (the family lands every change by a squash merge on GitHub, so it is the
 *  merge time). With no bump run in view — a repo with no kit-pin-bump.yml,
 *  or none in the runs list — it falls back to the old rule, more than one
 *  commit behind. Returns 'current' | 'lagging' | 'stale'. */
export function pinVerdict({ behind, oldestMissing = null, bumpStartedAt = null }) {
  if (!behind) return 'current';
  if (bumpStartedAt && oldestMissing) {
    return Date.parse(oldestMissing) < Date.parse(bumpStartedAt) ? 'stale' : 'lagging';
  }
  return behind > 1 ? 'stale' : 'lagging';
}

/** The repo's raw runs, one request per event. The scheduled list feeds
 *  question 1; all four feed the default-branch view. Asked per EVENT, not as
 *  one `?branch=` page, because a single page is the newest hundred runs of
 *  every kind: Zepbound-'s reminder cron alone fills it in about two days, and
 *  a push run that went red before that would scroll out of view unreported. */
const BRANCH_EVENTS = ['push', 'workflow_dispatch', 'workflow_run'];

async function repoRuns(repo, branch) {
  const q = (extra) => api(`/repos/${OWNER}/${repo}/actions/runs?${extra}&per_page=100`);
  const b = encodeURIComponent(branch);
  const [schedule, ...onBranch] = await Promise.all([
    q('event=schedule'),
    ...BRANCH_EVENTS.map((e) => q(`branch=${b}&event=${e}`)),
  ]);
  const scheduled = schedule.workflow_runs || [];
  const branchRuns = onBranch.flatMap((d) => d.workflow_runs || []);
  return {
    scheduled,
    dispatched: branchRuns.filter((r) => r.event === 'workflow_dispatch'),
    onBranch: [...scheduled, ...branchRuns],
  };
}

/** The repo's workflows as GitHub knows them now: the paths that still exist,
 *  and the ones GitHub has DISABLED for inactivity. It does that by itself to a
 *  scheduled workflow after sixty days without repository activity, and a
 *  disabled cron's last run stays green for ever — it simply stops running,
 *  which the newest-run view reads as healthy. */
export function workflowInventory(workflows) {
  const existing = new Set();
  const disabled = [];
  for (const w of workflows || []) {
    existing.add(w.path);
    if (w.state === 'disabled_inactivity') disabled.push(String(w.path).replace('.github/workflows/', ''));
  }
  return { existing, disabled };
}

// The monitor's OWN workflow. Its run goes red whenever it has anything to
// report (the last step of family-liveness.yml), so judging it here would
// latch: a week with a finding reddens the run, the next week reports that red
// run as a finding and reddens its own run again, and the monitor never reads a
// healthy family again — not after its first bad Monday, and not after the
// could-not-check dispatch it made before its token existed (run 35789279594,
// which the default-branch view would otherwise report on the first run WITH a
// token). Its own failure is its red run and the rolling issue, not a finding
// about the family.
const SELF = { repo: 'vendor-cli', path: '.github/workflows/family-liveness.yml' };

/** The workflow paths the two run views may judge in `repo`: every one that
 *  still exists, less the monitor's own. */
export function judgedWorkflows(repo, existing) {
  const out = new Set(existing);
  if (String(repo).toLowerCase() === SELF.repo) out.delete(SELF.path);
  return out;
}

/** The newest completed run of each repo workflow on the default branch, over
 *  every event it is handed — main() passes the push, dispatch, workflow_run
 *  and scheduled runs — reported only when it is red and not a scheduled run
 *  (those are question 1's own half). Taking the newest across events is what lets a later
 *  green scheduled run clear an older red dispatch — the question is whether
 *  the branch is red NOW. A pull_request run whose head branch happens to be
 *  named like the default branch is a fork's, not this branch's. Dependabot's
 *  and Copilot's dynamic workflows live outside .github/workflows and are not
 *  the repo's automation. */
export function redOnDefaultBranch(workflowRuns, now = NOW, existing = null) {
  const newest = new Map();
  for (const run of workflowRuns || []) {
    if (run.status !== 'completed') continue;
    if (['pull_request', 'pull_request_target'].includes(run.event)) continue;
    if (!String(run.path || '').startsWith('.github/workflows/')) continue;
    if (existing && !existing.has(run.path)) continue;
    const prev = newest.get(run.path);
    if (!prev || Date.parse(run.run_started_at) > Date.parse(prev.run_started_at)) newest.set(run.path, run);
  }
  return [...newest.values()]
    .filter((r) => r.event !== 'schedule' && isRed(r.conclusion))
    .map((r) => ({
      workflow: r.path.replace('.github/workflows/', ''),
      event: r.event,
      conclusion: r.conclusion,
      ageDays: (now - Date.parse(r.run_started_at)) / 86_400_000,
      url: r.html_url,
    }));
}

/** Is an open PR red, or conflicted? `pull` is the single-PR payload (the list
 *  endpoint carries no mergeability); `headRuns` the workflow runs on its head
 *  commit. The newest completed run of each workflow decides, so a red run
 *  that a later run of the same workflow went green over is not reported.
 *  GitHub computes mergeability lazily and may still answer `unknown` — that
 *  is reported as nothing, not as a conflict and not as a failure to check.
 *
 *  Workflow RUNS, not the check-runs endpoint: a fine-grained token reads check
 *  runs only with the Checks permission, which the documented scope (contents,
 *  actions, pull-requests) does not grant. Every family check is an Actions
 *  workflow, so the runs carry the same verdict under the scope the token has —
 *  and a 403 here would have turned every repo with an open bot PR into
 *  could-not-check. */
export function pullHealth(pull, headRuns) {
  const newest = new Map();
  let pending = false;
  for (const run of headRuns || []) {
    if (run.status !== 'completed') { pending = true; continue; }
    const key = run.path || run.name;
    const prev = newest.get(key);
    if (!prev || Date.parse(run.run_started_at) > Date.parse(prev.run_started_at)) newest.set(key, run);
  }
  const finals = [...newest.values()];
  const red = [...new Set(finals.filter((r) => isRed(r.conclusion)).map((r) => r.name || r.path))].sort();
  const conflicted = pull?.mergeable_state === 'dirty';
  // GREEN: every workflow's newest run on the head finished without failing,
  // at least one of them succeeded, nothing is still running, and GitHub does
  // not report a conflict. A bot PR's own pull_request run that waits for an
  // approval nobody gives concludes `action_required`; it is neither red nor
  // a success, and the dispatched run beside it decides. greenSince is when
  // the last of those runs finished.
  const green = !pending && !conflicted && !red.length && finals.some((r) => r.conclusion === 'success');
  const greenSince = green
    ? finals.map((r) => r.updated_at || r.run_started_at).filter(Boolean).sort().at(-1) || null
    : null;
  return { red, conflicted, green, greenSince };
}

/** The open PRs that are done and not landed: not drafts, green and mergeable
 *  on their head (pullHealth) for more than READY_PR_HOURS, and not held on
 *  purpose. Bot or person alike: a finished PR a session forgot to merge is
 *  the same loose end as a bot PR whose own merge was refused. A hold mutes
 *  it only on the same two conditions as everywhere else here: the label AND
 *  a `#<number>` in the repo-specific half of MAINTENANCE.md (`doc`; null when
 *  it was not read, which mutes nothing). */
export function readyPulls(pulls, health = new Map(), doc = null, now = NOW) {
  const out = [];
  for (const p of pulls || []) {
    if (p.draft) continue;
    const h = health.get(p.number);
    if (!h || !h.green || !h.greenSince) continue;
    if (isHeldLabel(p.labels) && doc !== null && recordsPull(doc, p.number)) continue;
    const hours = (now - Date.parse(h.greenSince)) / 3_600_000;
    if (hours > READY_PR_HOURS) {
      out.push({ number: p.number, title: p.title, url: p.url, bot: p.bot, labels: p.labels, hours });
    }
  }
  return out;
}

/** A short, stable digest of what needs attention: the same findings on two
 *  days give the same value, whatever the ages in their wording. The workflow
 *  compares it with the last comment's and comments only when it changes, or
 *  when a week has passed, so a daily run does not repeat itself daily. */
export function findingsFingerprint(keys, unchecked = []) {
  const all = [...keys, ...unchecked.map((u) => `could-not-check|${String(u).split(':')[0]}`)];
  return createHash('sha256').update([...new Set(all)].sort().join('\n')).digest('hex').slice(0, 16);
}

async function botPullHealth(repo, p) {
  const [detail, runs] = await Promise.all([
    api(`/repos/${OWNER}/${repo}/pulls/${p.number}`),
    api(`/repos/${OWNER}/${repo}/actions/runs?head_sha=${p.sha}&per_page=100`),
  ]);
  return pullHealth(detail, runs.workflow_runs);
}

/** The `auto/*` branches among a matching-refs answer. The API matches by
 *  PREFIX, so `heads/auto` also returns a branch named `automation-x`; the
 *  filter is what makes the answer mean "under auto/". (The request used to
 *  carry the slash itself — `heads/auto/` — which GitHub accepts but an
 *  egress proxy that canonicalizes paths refuses with a 400, and that turned
 *  every hand-run of this script from a session into could-not-check.) */
export function autoBranchNames(refs) {
  return (refs || [])
    .map((r) => String(r.ref || ''))
    .filter((ref) => ref.startsWith('refs/heads/auto/'))
    .map((ref) => ref.replace('refs/heads/', ''));
}

async function autoBranches(repo) {
  return autoBranchNames(await api(`/repos/${OWNER}/${repo}/git/matching-refs/heads/auto`, { allow404: true }));
}

async function openPulls(repo) {
  const pulls = await api(`/repos/${OWNER}/${repo}/pulls?state=open&per_page=100`);
  return (pulls || []).map((p) => ({
    number: p.number,
    title: p.title,
    head: p.head?.ref,
    author: p.user?.login,
    sha: p.head?.sha,
    bot: p.user?.type === 'Bot' || /dependabot|github-actions/i.test(p.user?.login || ''),
    ageDays: days(p.created_at),
    draft: p.draft,
    url: p.html_url,
    // On the list payload already — the hold rule costs no request per PR.
    labels: (p.labels || []).map((l) => l?.name).filter(Boolean),
  }));
}

/** Does a PR carry the hold label? GitHub treats label names
 *  case-insensitively (a repo cannot have both `hold` and `Hold`), so this
 *  does too. Only the whole name counts: `on hold` and `holding` are other
 *  labels, and a near-miss simply leaves the PR judged as unlabelled. */
export function isHeldLabel(labels) {
  return (labels || []).some((l) => String(typeof l === 'string' ? l : l?.name).toLowerCase() === HOLD_LABEL);
}

/** Does MAINTENANCE.md record PR `number`? A mention as `#<number>` in the
 *  REPO-SPECIFIC half — the canonical family block is identical in fifteen
 *  repos and can record no one repo's decision, so a number in it counts for
 *  none of them. `#2560` is not `#256`, and `pwa-kit#256` (another repo's
 *  PR) or `&#256;` (an HTML entity) is not a mention of this repo's #256. */
export function recordsPull(doc, number) {
  if (typeof doc !== 'string' || !Number.isSafeInteger(number) || number < 1) return false;
  return new RegExp(`(?<![\\w&])#${number}(?!\\d)`).test(splitDoc(doc).own);
}

/** Sort a repo's open PRs into what question 4 reports and what it lists as
 *  held. `health` maps a bot PR's number to pullHealth()'s verdict; a PR
 *  missing from it is one whose verdict could not be read (main() reports that
 *  as could-not-check), so it is still judged stale by age and held by record,
 *  just not red or conflicted on a verdict nobody saw. `doc` is
 *  the repo's MAINTENANCE.md, or null when it was not read — because no bot PR
 *  carries the label, or because it could not be read, which main() reports as
 *  could-not-check. Until the record has been read AND names the PR, the label
 *  mutes nothing: the PR is judged exactly as an unlabelled one, and a label
 *  the record does not back is reported as `unrecorded` on top. A PR opened by
 *  a person is not question 4's business, label or no label. */
export function triageBotPulls(pulls, health = new Map(), doc = null) {
  const out = { stalePulls: [], badPulls: [], held: [], unrecorded: [] };
  for (const p of pulls || []) {
    if (!p.bot) continue;
    const h = health.get(p.number) || { red: [], conflicted: false };
    if (isHeldLabel(p.labels) && doc !== null) {
      if (recordsPull(doc, p.number)) {
        out.held.push({
          number: p.number, title: p.title, ageDays: p.ageDays, url: p.url, red: h.red, conflicted: h.conflicted,
        });
        continue;
      }
      out.unrecorded.push(p);
    }
    if (p.ageDays > STALE_PR_DAYS) out.stalePulls.push(p);
    if (h.red.length || h.conflicted) {
      out.badPulls.push({ number: p.number, title: p.title, url: p.url, red: h.red, conflicted: h.conflicted });
    }
  }
  return out;
}

/** The repo's MAINTENANCE.md on its default branch, through the contents
 *  scope the token already has. Read only for a repo with a held bot PR, and
 *  once. Missing or unreadable is COULD NOT CHECK, never "not recorded" and
 *  never "recorded": the monitor has learned nothing about the hold. */
async function maintenanceDoc(repo, branch) {
  const path = `/repos/${OWNER}/${repo}/contents/MAINTENANCE.md?ref=${encodeURIComponent(branch)}`;
  const file = await api(path, { allow404: true });
  if (!file) {
    throw new CouldNotCheck(`MAINTENANCE.md: not found on ${branch}, so there is no record to check a \`${HOLD_LABEL}\` label against`);
  }
  if (typeof file.content !== 'string' || file.encoding !== 'base64') {
    throw new CouldNotCheck(`MAINTENANCE.md: not readable through the contents API (encoding ${file.encoding ?? 'none'})`);
  }
  return Buffer.from(file.content, 'base64').toString('utf8');
}

async function pins(repo) {
  const file = await api(`/repos/${OWNER}/${repo}/contents/package.json`, { allow404: true });
  if (!file?.content) return null; // Zepbound- has no package.json — not a fault.
  let pkg;
  try {
    pkg = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
  } catch (e) {
    throw new CouldNotCheck(`${repo}: package.json did not parse (${e.message})`);
  }
  return parseKitPins(pkg);
}

export function parseKitPins(pkg) {
  // Both blocks: a kit pins vendor-cli in `dependencies` (its vendor shim
  // resolves the CLI from inside the package, so a consumer install must bring
  // it), while an app pins every kit in `devDependencies`. Scanning only one
  // is how a pin goes unwatched.
  const all = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const out = {};
  for (const [name, spec] of Object.entries(all)) {
    const kit = KIT_REPO_BY_PACKAGE[name];
    if (!kit) continue;
    const m = /#([0-9a-f]{7,40})$/.exec(String(spec));
    if (m) out[kit] = m[1];
  }
  return out;
}

async function kitHeads() {
  const heads = {};
  for (const kit of new Set(Object.values(KIT_REPO_BY_PACKAGE))) {
    const r = await api(`/repos/${OWNER}/${kit}`);
    const branch = await api(`/repos/${OWNER}/${kit}/branches/${r.default_branch}`);
    heads[kit] = branch.commit.sha;
  }
  return heads;
}

/** How far behind a pin is, and since when. The SHA alone cannot say, so this
 *  compares: `behind` is the distance, `oldestMissing` the committer date of
 *  the oldest commit the pin lacks (the compare payload lists them, oldest
 *  first, up to 250). pinVerdict decides what the two mean. */
export function pinLag(cmp) {
  if (!cmp || !Number.isInteger(cmp.ahead_by)) return null;
  const dates = (cmp.commits || [])
    .map((c) => c?.commit?.committer?.date)
    .filter((d) => typeof d === 'string' && !Number.isNaN(Date.parse(d)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return { behind: cmp.ahead_by, oldestMissing: dates[0] ?? null };
}

async function lagOfPin(kit, sha, headSha) {
  if (sha && headSha.startsWith(sha)) return { behind: 0, oldestMissing: null };
  return pinLag(await api(`/repos/${OWNER}/${kit}/compare/${sha}...${headSha}`, { allow404: true }));
}

/** What one answer of the Dependabot alerts endpoint says about the SWITCH:
 *  'on', 'off', 'not-off' (the token may not read alerts, and GitHub did not
 *  say they are disabled — see "EVERY CALL STAYS INSIDE THAT SCOPE" above for
 *  the measurement), or null for an answer that says nothing. */
export function alertsVerdict(status, message = '') {
  if (status === 200) return 'on';
  if (/^Dependabot alerts are disabled/i.test(message)) return 'off';
  if (status === 403 && /^Resource not accessible/i.test(message)) return 'not-off';
  return null;
}

async function alertsState(repo) {
  const path = `/repos/${OWNER}/${repo}/dependabot/alerts?per_page=1`;
  const res = await request(path);
  // The alerts themselves are not this script's business and are not read.
  const message = res.status === 200 ? '' : String((await res.json().catch(() => null))?.message ?? '');
  const verdict = alertsVerdict(res.status, message);
  if (!verdict) throw new CouldNotCheck(`${path}: HTTP ${res.status}${message ? ` (${message.slice(0, 120)})` : ''}`);
  return verdict;
}

/** The highest vX.Y.Z among a matching-refs answer, by semver and not by list
 *  order (as text, v0.9.0 sorts after v0.24.0). */
export function newestVersionTag(refs) {
  const versions = (refs || [])
    .map((r) => /^refs\/tags\/v(\d+)\.(\d+)\.(\d+)$/.exec(String(r?.ref || '')))
    .filter(Boolean)
    .map((m) => m.slice(1).map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return versions.length ? `v${versions.at(-1).join('.')}` : null;
}

// The bump's nested release.yml call, the one place this repo pins its own
// release: Dependabot rolls that line after EVERY release, so counting it
// would ask for a release for ever.
const SELF_PIN_FILE = '.github/workflows/kit-pin-bump.yml';
const SELF_PIN_LINE = /^[+-]\s*uses: jsvolos63\/vendor-cli\/\.github\/workflows\/release\.yml@[0-9a-f]{40} # v\d+\.\d+\.\d+\s*$/;

/** The consumer-facing files among a compare or commit payload's `files`,
 *  less a kit-pin-bump.yml whose every changed line is that pin. A file with
 *  no `patch` (GitHub leaves it out of a very large one) counts. */
export function consumerFacing(files) {
  return (files || []).filter((f) => {
    if (!CONSUMER_WORKFLOWS.includes(f.filename) && !String(f.filename).startsWith(CONSUMER_ACTIONS)) return false;
    if (f.filename !== SELF_PIN_FILE || typeof f.patch !== 'string') return true;
    const changed = f.patch.split('\n').filter((l) => /^[+-]/.test(l));
    return !changed.length || changed.some((l) => !SELF_PIN_LINE.test(l));
  }).map((f) => f.filename);
}

/** What main changed in the files consumers call, and no release carries:
 *  { tag, files, since }, or null when there is nothing. `files` is the NET
 *  difference from the newest release, so a change taken back is not one.
 *  `since` is the date of the oldest unreleased commit that changed one of
 *  them, read commit by commit from the oldest, since the compare payload
 *  does not say which commit changed what; it stops at the first hit. */
async function unreleasedWorkflows(repo, branch) {
  const base = `/repos/${OWNER}/${repo}`;
  const tag = newestVersionTag(await api(`${base}/git/matching-refs/tags/v`));
  if (!tag) throw new CouldNotCheck('no vX.Y.Z tag to compare the workflows against');
  const cmp = await api(`${base}/compare/${tag}...${encodeURIComponent(branch)}`);
  const files = consumerFacing(cmp.files);
  if (!files.length) return null;
  for (const c of cmp.commits || []) {
    const commit = await api(`${base}/commits/${c.sha}`);
    if (consumerFacing(commit.files).some((f) => files.includes(f))) {
      return { tag, files, since: commit.commit.committer.date };
    }
  }
  throw new CouldNotCheck(`${files.join(', ')} differ from ${tag}, but no commit since it changed them`);
}

async function main() {
  if (!TOKEN) {
    const msg =
      'family-liveness: no FAMILY_READ_TOKEN (or GH_TOKEN) in the environment.\n' +
      '  This job reads fifteen repos, and a repo-scoped GITHUB_TOKEN cannot see its siblings,\n' +
      '  so it needs a PAT with read access to contents, actions and pull-requests on ' + OWNER + '.\n' +
      '  Exiting 2 (COULD NOT CHECK) rather than 0: an unconfigured monitor must never read as a\n' +
      '  healthy family.';
    if (JSON_OUT) console.log(JSON.stringify({ status: 'could-not-check', reason: 'no token' }, null, 2));
    else console.error(msg);
    process.exit(2);
  }

  const findings = [];
  const findingKeys = [];
  const unchecked = [];
  const rows = [];
  // Every finding carries a stable key (repo, kind, subject) beside its text,
  // which has ages in it: findingsFingerprint() digests the keys.
  const add = (key, text) => { findingKeys.push(key); findings.push(text); };

  let heads;
  try {
    heads = await kitHeads();
  } catch (e) {
    if (!(e instanceof CouldNotCheck)) throw e;
    unchecked.push(`kit HEADs: ${e.message}`);
    heads = {};
  }

  for (const { repo, kind } of REPOS) {
    const row = {
      repo, kind, scheduled: [], disabled: [], redOnMain: [], stranded: [], stalePulls: [], badPulls: [], held: [],
      unrecordedHolds: [], readyPulls: [], stalePins: [], alerts: null, unreleased: null, unchecked: [],
    };
    try {
      const [branches, pulls, repoPins, meta, wfs] = await Promise.all([
        autoBranches(repo),
        openPulls(repo),
        pins(repo),
        api(`/repos/${OWNER}/${repo}`),
        api(`/repos/${OWNER}/${repo}/actions/workflows?per_page=100`),
      ]);
      const { existing: present, disabled } = workflowInventory(wfs.workflows);
      const existing = judgedWorkflows(repo, present);
      const raw = await repoRuns(repo, meta.default_branch);
      const runs = newestScheduledPerWorkflow(raw.scheduled, NOW, existing, raw.dispatched);
      const redOnMain = redOnDefaultBranch(raw.onBranch, NOW, existing);

      row.scheduled = runs;
      for (const r of runs) {
        if (r.conclusion !== 'success') {
          const how = r.event === 'workflow_dispatch' ? ' (its newest run, a dispatch)' : '';
          add(`${repo}|scheduled|${r.workflow}|${r.conclusion}`,
            `${repo}: scheduled \`${r.workflow}\` last ran ${r.ageDays.toFixed(0)}d ago${how} and ` +
            `concluded **${r.conclusion}** — ${r.url}`
          );
        }
      }

      row.disabled = disabled;
      for (const w of disabled) {
        add(`${repo}|disabled|${w}`,
          `${repo}: \`${w}\` has been DISABLED by GitHub for inactivity — it no longer runs at all, ` +
          'and its last run reads green for ever. Re-enable it on the Actions page.'
        );
      }

      // Read apart from the calls above, so a failure here costs this answer
      // and no other.
      try {
        row.alerts = await alertsState(repo);
      } catch (e) {
        if (!(e instanceof CouldNotCheck)) throw e;
        row.unchecked.push(`Dependabot alerts: ${e.message}`);
      }
      if (row.alerts === 'off') {
        add(`${repo}|alerts-off`,
          `${repo}: Dependabot alerts are switched OFF, so a new advisory in its tree gets no alert and no security ` +
          `PR — turn on Dependabot alerts and Dependabot security updates: https://github.com/${OWNER}/${repo}/settings/security_analysis`
        );
      }

      if (repo === SELF.repo) {
        try {
          row.unreleased = await unreleasedWorkflows(repo, meta.default_branch);
        } catch (e) {
          if (!(e instanceof CouldNotCheck)) throw e;
          row.unchecked.push(`unreleased workflows: ${e.message}`);
        }
        const u = row.unreleased;
        if (u && days(u.since) > UNRELEASED_WORKFLOW_DAYS) {
          const names = u.files.map((f) => f.replace('.github/workflows/', ''));
          add(`${repo}|unreleased|${names.join(',')}`,
            `${repo}: ${names.map((n) => `\`${n}\``).join(', ')} changed on ${meta.default_branch}, the oldest change ` +
            `${days(u.since).toFixed(0)}d ago, and ${u.tag} is still the newest release — consumers call ${names.length > 1 ? 'them' : 'it'} at a release's commit, ` +
            'so the change has reached nobody. Bump the version in package.json if it still names that release, and the release tags itself; if it is already higher, the release run failed.'
          );
        }
      }

      // One line per failing workflow: one question 1 already reports red is
      // not repeated here.
      const redScheduled = new Set(runs.filter((r) => r.conclusion !== 'success').map((r) => r.workflow));
      row.redOnMain = redOnMain.filter((r) => !redScheduled.has(r.workflow));
      for (const r of row.redOnMain) {
        add(`${repo}|red-on-default|${r.workflow}|${r.conclusion}`,
          `${repo}: \`${r.workflow}\` is red on ${meta.default_branch} — its newest ${r.event} run ` +
          `(${r.ageDays.toFixed(0)}d ago) concluded **${r.conclusion}** — ${r.url}`
        );
      }

      // A pushed auto/* branch with no pull request is the automation having
      // done its work and failed to deliver it — invisible on the workflow page
      // once the run has scrolled away, and the exact shape of the five-week
      // outage this script was written for.
      const headsWithPr = new Set(pulls.map((p) => p.head));
      row.stranded = branches.filter((b) => !headsWithPr.has(b));
      for (const b of row.stranded) {
        add(`${repo}|stranded|${b}`,
          `${repo}: branch \`${b}\` has been pushed with no open pull request — the automation ` +
          'committed work it could not deliver (check "Allow GitHub Actions to create and approve ' +
          'pull requests" in Settings > Actions > General).'
        );
      }

      // Every open bot PR, whatever its age: a red one is a PR the merge
      // automation will never land, and a fresh one going red is the first
      // sign of a canonical-text edit here reddening the family. Held PRs
      // included — their state is shown beside them in the Held list.
      const bots = pulls.filter((q) => q.bot);
      // Every bot PR, and every PR a person or session opened that is not a
      // draft: the ready check below covers both.
      const judged = pulls.filter((q) => q.bot || !q.draft);
      const health = new Map();
      for (const p of judged) {
        // A verdict that cannot be read is recorded against that PR, and the
        // repo is still judged: every other question here needs only the list
        // payload, and a read failure must not take a stale PR's finding, a
        // hold, or the pins below out of the report. (Before the hold rule the
        // stale findings were pushed ahead of these reads, so one PR's 5xx
        // could only cost the red/conflicted half.)
        try {
          health.set(p.number, await botPullHealth(repo, p));
        } catch (e) {
          if (!(e instanceof CouldNotCheck)) throw e;
          row.unchecked.push(`${p.bot ? 'bot ' : ''}PR #${p.number}: ${e.message}`);
        }
      }

      // MAINTENANCE.md is read only when a bot PR carries the hold label, and
      // once per repo. Its failure is recorded against this repo and the rest
      // of the repo is still checked; the labelled PRs are then judged as if
      // unlabelled, since nothing has confirmed the hold.
      // A person's PR needs the record only when it is ready: a hold is the
      // one thing that keeps a ready PR out of the report.
      const labelled = [
        ...bots.filter((p) => isHeldLabel(p.labels)),
        ...readyPulls(pulls.filter((q) => !q.bot), health).filter((p) => isHeldLabel(p.labels)),
      ];
      let doc = null;
      if (labelled.length) {
        try {
          doc = await maintenanceDoc(repo, meta.default_branch);
        } catch (e) {
          if (!(e instanceof CouldNotCheck)) throw e;
          row.unchecked.push(`\`${HOLD_LABEL}\` on ${labelled.map((p) => '#' + p.number).join(', ')}: ${e.message}`);
        }
      }
      const triage = triageBotPulls(pulls, health, doc);

      // Ready first: a green, mergeable PR left open is reported as that, and
      // not again as merely stale.
      row.readyPulls = readyPulls(pulls, health, doc);
      for (const p of row.readyPulls) {
        add(`${repo}|ready-pr|${p.number}`,
          `${repo}: PR #${p.number} "${p.title}" has been green and mergeable for ${Math.floor(p.hours)}h and is ` +
          `still open — merge it, or label it \`${HOLD_LABEL}\` and record why in MAINTENANCE.md` +
          `${p.bot ? ' (a bot PR: when its own merge is refused, a session or the owner merges it)' : ''} — ${p.url}`
        );
      }
      const ready = new Set(row.readyPulls.map((p) => p.number));
      row.stalePulls = triage.stalePulls.filter((p) => !ready.has(p.number));
      for (const p of row.stalePulls) {
        add(`${repo}|stale-pr|${p.number}`, `${repo}: bot PR #${p.number} "${p.title}" is ${p.ageDays.toFixed(0)}d old — ${p.url}`);
      }

      row.badPulls = triage.badPulls;
      for (const p of row.badPulls) {
        const why = [
          p.red.length ? `red (${p.red.join(', ')})` : '',
          p.conflicted ? 'conflicted' : '',
        ].filter(Boolean).join(' and ');
        add(`${repo}|bad-pr|${p.number}|${why}`, `${repo}: bot PR #${p.number} "${p.title}" is ${why} — ${p.url}`);
      }

      row.held = triage.held;
      row.unrecordedHolds = triage.unrecorded.map((p) => p.number);
      for (const p of triage.unrecorded) {
        add(`${repo}|unrecorded-hold|${p.number}`,
          `${repo}: bot PR #${p.number} "${p.title}" carries the \`${HOLD_LABEL}\` label but MAINTENANCE.md ` +
          `does not mention #${p.number} — held without a recorded reason. Record the hold (why, and what ` +
          `would lift it) in MAINTENANCE.md, or take the label off — ${p.url}`
        );
      }

      if (repoPins && Object.keys(heads).length) {
        // The repo's newest kit-pin-bump run, scheduled or dispatched, is
        // what a pin's lag is judged against (pinVerdict).
        const bump = runs.find((r) => r.workflow === BUMP_WORKFLOW);
        for (const [kit, sha] of Object.entries(repoPins)) {
          if (!heads[kit]) continue;
          let lag;
          try {
            lag = await lagOfPin(kit, sha, heads[kit]);
          } catch (e) {
            if (!(e instanceof CouldNotCheck)) throw e;
            row.unchecked.push(`pin ${kit}: ${e.message}`);
            continue;
          }
          if (lag === null) {
            row.unchecked.push(`pin ${kit}: ${sha.slice(0, 7)} does not compare against HEAD`);
          } else if (pinVerdict({ ...lag, bumpStartedAt: bump?.startedAt }) === 'stale') {
            row.stalePins.push({ kit, sha: sha.slice(0, 7), behind: lag.behind });
            const why = bump && lag.oldestMissing
              ? `, missing a commit from ${lag.oldestMissing.slice(0, 10)} that its kit-pin bump of ` +
                `${bump.startedAt.slice(0, 10)} should have landed`
              : '';
            add(`${repo}|stale-pin|${kit}`,
              `${repo}: \`@jfs/${kit}\` pin ${sha.slice(0, 7)} is ${lag.behind} commits behind ${kit}'s default branch${why}`
            );
          }
        }
      }
    } catch (e) {
      if (!(e instanceof CouldNotCheck)) throw e;
      row.unchecked.push(e.message);
    }
    // Aggregated in ONE place: the catch above and the per-pin catches inside
    // both record onto `row`, so collecting here is what keeps a repo that
    // failed two different ways from being reported twice.
    unchecked.push(...row.unchecked.map((u) => `${repo}: ${u}`));
    rows.push(row);
  }

  // A held PR is neither a finding nor a could-not-check: the status is
  // decided without it, so a family whose only open business is recorded
  // holds reads healthy and exits 0.
  const status = unchecked.length ? 'could-not-check' : findings.length ? 'needs-attention' : 'healthy';
  const held = heldAcross(rows);
  const fingerprint = findingsFingerprint(findingKeys, unchecked);

  if (JSON_OUT) {
    console.log(JSON.stringify({ status, fingerprint, findings, findingKeys, unchecked, held, repos: rows }, null, 2));
  } else if (MD_OUT) {
    console.log(renderMarkdown(status, findings, unchecked, rows, fingerprint));
  } else {
    console.log(`jfs family liveness — ${REPOS.length} repos, ${status}\n`);
    for (const f of findings) console.log(`  ! ${f.replace(/[`*]/g, '')}`);
    for (const u of unchecked) console.log(`  ? could not check — ${u}`);
    for (const h of held) console.log(`  ~ held (recorded in MAINTENANCE.md) — ${heldLine(h)}`);
    if (!findings.length && !unchecked.length) {
      console.log(
        '  every scheduled run green, no default branch red, no bot PR stale/red/conflicted, no green PR left open' +
        (held.length ? ` but the ${held.length} held on purpose` : '') +
        ', nothing stranded, every pin current, no Dependabot alerts known to be off, ' +
        `no workflow change here has waited more than ${UNRELEASED_WORKFLOW_DAYS} days for a release.`
      );
    }
  }

  // Could-not-check outranks a clean result: a partial look must not report the
  // family healthy on the strength of the repos it did manage to read.
  process.exit(unchecked.length ? 2 : findings.length ? 1 : 0);
}

/** Every held PR across the report, tagged with its repo. */
export function heldAcross(rows) {
  return (rows || []).flatMap((r) => (r.held || []).map((h) => ({ repo: r.repo, ...h })));
}

function heldLine(h) {
  const state = [
    h.red?.length ? `red (${h.red.join(', ')})` : '',
    h.conflicted ? 'conflicted' : '',
  ].filter(Boolean).join(' and ');
  return `${h.repo} #${h.number} "${h.title}" — ${h.ageDays.toFixed(0)}d old${state ? `, ${state}` : ''} — ${h.url}`;
}

export function renderMarkdown(status, findings, unchecked, rows, fingerprint = null) {
  const held = heldAcross(rows);
  const out = [];
  out.push(`## Family automation liveness — ${status}`, '');
  if (findings.length) {
    out.push(`### ${findings.length} finding${findings.length === 1 ? '' : 's'}`, '');
    for (const f of findings) out.push(`- ${f}`);
    out.push('');
  }
  if (unchecked.length) {
    out.push(`### Could not check (${unchecked.length}) — this is not a clean bill of health`, '');
    for (const u of unchecked) out.push(`- ${u}`);
    out.push('');
  }
  if (!findings.length && !unchecked.length) {
    out.push(
      'Every repo\'s last scheduled run succeeded, no default branch is red, no `auto/*` branch is stranded, ' +
      `no bot PR is stale, red or conflicted${held.length ? ' but the ones held on purpose below' : ''}, ` +
      'no green PR has been left open a day, ' +
      'every `@jfs/*` pin is current, no repo\'s Dependabot alerts are known to be off, ' +
      `and no workflow change here has waited more than ${UNRELEASED_WORKFLOW_DAYS} days for a release.`,
      ''
    );
  }
  if (held.length) {
    out.push(
      '### Held (recorded in MAINTENANCE.md)', '',
      `Bot PRs carrying the \`${HOLD_LABEL}\` label that their repo's MAINTENANCE.md records by number — the ` +
      'decision, its reason and what would lift it are written there. Not findings, so on their own they neither ' +
      'redden the run nor comment on the issue; listed in every report so that one which does never omits them.',
      ''
    );
    for (const h of held) out.push(`- ${heldLine(h)}`);
    out.push('');
  }
  out.push(
    '### Per repo', '',
    '| repo | scheduled runs | red on default branch | stranded | stale bot PRs | red / conflicted bot PRs | held bot PRs | green, left open | pins behind | Dependabot alerts | unreleased workflows |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  );
  for (const r of rows) {
    const runs = r.scheduled.length
      ? r.scheduled.map((s) => {
        const mark = s.conclusion === 'success' ? '✓' : '✗ ' + s.conclusion;
        return `${s.workflow.replace(/\.ya?ml$/, '')} ${mark}${s.event === 'workflow_dispatch' ? ' (dispatch)' : ''}`;
      }).join('<br>')
      : '_none_';
    // Rows built before a column existed (or by a test) may lack its field.
    const redOnMain = [
      ...(r.redOnMain || []).map((m) => `${m.workflow.replace(/\.ya?ml$/, '')} ✗ ${m.conclusion}`),
      ...(r.disabled || []).map((w) => `${w.replace(/\.ya?ml$/, '')} ✗ disabled`),
    ].join('<br>');
    const badPulls = (r.badPulls || [])
      .map((p) => `#${p.number} ${[p.red.length ? 'red' : '', p.conflicted ? 'conflicted' : ''].filter(Boolean).join('+')}`)
      .join(', ');
    const heldCell = [
      ...(r.held || []).map((h) => `#${h.number}`),
      ...(r.unrecordedHolds || []).map((n) => `#${n} ✗ unrecorded`),
    ].join(', ');
    out.push(
      `| ${r.repo} | ${runs} | ${redOnMain || '—'} | ${r.stranded.join(', ') || '—'} | ` +
      `${r.stalePulls.map((p) => '#' + p.number).join(', ') || '—'} | ${badPulls || '—'} | ${heldCell || '—'} | ` +
      `${(r.readyPulls || []).map((p) => '#' + p.number).join(', ') || '—'} | ` +
      `${r.stalePins.map((p) => `${p.kit} −${p.behind}`).join(', ') || '—'} | ` +
      `${{ on: 'on', off: '✗ off', 'not-off': 'not off' }[r.alerts] || '—'} | ` +
      `${(r.unreleased?.files || []).map((f) => f.replace('.github/workflows/', '')).join(', ') || '—'} |`
    );
  }
  if (rows.some((r) => r.alerts === 'not-off')) {
    out.push(
      '', '`not off` under Dependabot alerts: the token may not read the alerts, and GitHub did not say they are ' +
      'disabled, which it did say of every repo that had them off when this was measured (2026-12-25, with a ' +
      'GitHub App\'s token).'
    );
  }
  out.push('', '_Generated by `tools/family-liveness.mjs`. See the family maintenance protocol, "Who watches the watchers"._');
  // Read back by family-liveness.yml to decide whether this report is news.
  if (fingerprint) out.push('', `<!-- liveness-fingerprint: ${fingerprint} -->`);
  return out.join('\n');
}

// Guarded so the pure exports above can be imported by the test suite without
// this script reaching the network or calling process.exit().
if (invokedAsScript(import.meta.url)) {
  await main();
}
