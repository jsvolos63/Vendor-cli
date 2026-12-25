# Maintaining @jfs/vendor-cli

This repo's own health is the shortest thing in this file: 345 tests green,
`eslint .` clean, no advisories, nothing vendored that could drift, nothing
deployed, and every version from `v0.17.0` to `v0.21.10` carrying a tag. What
maintenance here actually turns on is that nearly every file in this repository
is an **input to thirteen others** — four reusable workflows, one shared action, two canonical
texts, one sanitizer policy, one code generator and one module linker — so the
failure that matters is never "vendor-cli is broken". It is *"vendor-cli
changed, and somewhere else went quietly red."* Nothing in this repository has
ever been able to notice that, and the monitor that notices part of it,
`.github/workflows/family-liveness.yml`, has read the family's repos only since
2026-09-23 (fourteen then; availability was added on 2026-11-06), when its token was created (runs 35914155538 and 35918562939, 44
findings each, on the rolling issue #60).

## What runs by itself

| Automation | Fires | Lands by itself | Leaves for a session | How a failure would be noticed |
| --- | --- | --- | --- | --- |
| `.github/workflows/test.yml` → `family-ci.yml` **locally** (`uses: ./…`), with `node-version-file: .nvmrc`, `install-command: npm ci --ignore-scripts`, `audit: true`, `audit-signatures: true`, `run: npm run lint` + `npm test`, `version-guard-paths: index.mjs bin family tools module-graph` | every push on every branch, every `pull_request`, `workflow_dispatch` | — it *is* the gate | nothing | red on the commit or the PR. The only automation here whose failure appears where somebody is already looking. |
| `.github/workflows/release-self.yml` → `release.yml` locally | `workflow_run` on **Test** completed, `branches: [main]`; plus `workflow_dispatch` | the `v<version>` tag and its GitHub release | nothing | nothing — but it demonstrably works here. Every version back to `v0.17.0` is tagged and `v0.21.7` sits on `7a1e0b5`. Merges to `main` in this repo are made with a user token, which fires the push CI run the gate waits on; that is why this repo does not have the untagged-version problem three consumers do. |
| `.github/workflows/dependabot-merge-self.yml` → `dependabot-merge.yml` locally | `workflow_run` on **Test** completed | every minor/patch bump, squash-merged on green — except, since 0.22.0, a grouped update of a direct production dependency (here only `esbuild`) and, since 0.24.1, a grouped development update whose lockfile moves a production entry | **every major**, those two, and any PR the parser cannot read | a PR sits open and nobody is told — until the monitor's daily run, which reports a bot PR that is red or conflicted at any age, not only one older than a week. A PR held on purpose carries the label `hold` and is named by number in this file, and is then listed as held rather than reported. |
| `.github/workflows/family-liveness.yml` (`cron: '10 8 * * *'`, daily at 08:10 UTC since 2026-11-05, ~90 minutes after the monthly kit-pin bump on the 2nd) + dispatch | daily; comments on the issue only when the findings change or a week passes | the family's four weekly questions asked mechanically, question 4 including a green PR left open over a day, and two more since 0.24.1 (Dependabot alerts switched off in any repo; a consumer-facing workflow changed here and not released); one rolling issue in *this* repo; a red run | acting on whatever it finds | its own red run and issue #60. Run 35789279594 (dispatched 2026-09-22 21:53 UTC, 16:53 CDT) exited 2, could-not-check, because the `FAMILY_READ_TOKEN` secret did not exist, and opened #60 saying so — the failure mode working as designed. The owner created the token on 2026-09-23: run 35914155538's first attempt still met nine private repos answering 404 (exit 2), and its second attempt and run 35918562939 (20:19 and 20:49 UTC, 15:19 and 15:49 CDT) read all fourteen repos and exited 1 with 44 findings each. Two of those were Surf-Tracker #256, a Dependabot major held by decision in that repo's MAINTENANCE.md and red by design — which a monitor with no way to tell a hold from neglect reports every Monday for ever. Since 0.21.9 a bot PR labelled `hold` AND named as `#<number>` in its repo's MAINTENANCE.md is listed under "Held" instead; a label with no record is a finding of its own. Since 0.22.0 a dispatch of a scheduled workflow newer than its last scheduled run decides question 1, a pin is judged against the repo's own last bump run rather than a commit count, and a healthy run closes #60 — an open #60 means a session is needed now. |
| `.github/dependabot.yml` | npm monthly (weekly Tuesday until the owner's 2026-11-01 decision) — minor+patch in two groups, `production` (`esbuild`) and `minor-and-patch` (development), `open-pull-requests-limit: 5`; `github-actions` monthly (no limit set, so GitHub's default 5); a 7-day `cooldown` on both since 2026-10-01 | opening the PRs | the review of every major and of an `esbuild` minor/patch | a PR sits open — and the monitor reports it once it is a week old. |
| `.github/workflows/family-ci.yml`, `kit-pin-bump.yml`, `release.yml`, `dependabot-merge.yml` | `workflow_call` only — none of them has a trigger of its own | nothing, for this repo | — | see **Blast radius**. Three of the four run against this repo on every push; the fourth never does. |

Two absences shape everything below.

**There is no kit-pin bump here, and there cannot be.** This package pins no
`@jfs/*` kit — its only runtime dependency is `esbuild` — so it has no
`kit-pins:bump` script and no caller of `kit-pin-bump.yml`. The consequence is
the single most important fact in this file: `kit-pin-bump.yml` is the one
reusable workflow this repo **does not dogfood**. An edit to it is executed for
the first time in the consumer repos, at the monthly bump (the 2nd) after their
`uses:` pin has rolled to its release, on a page nobody opens. That is exactly
how it came to be broken for four to five weeks in four repos from two
unrelated causes, which is what the family protocol's "Who watches the
watchers" section was written from.

**There is nothing to deploy.** No site, no functions, no service worker, no
cached shell, no `netlify.toml`, no `versionStamp` block. "Green CI is not
delivered" in the family block below still applies, but *delivered* here means
**a consumer's pin has moved to this commit**: the npm pin (the generator, the
bins, the link gate) by the monthly kit-pin bump, which refuses to touch
`.github/`, and the `uses:` pins (the four workflows, the shared action) by
Dependabot's `github-actions` entry or by hand. The bump is the half that
silently stopped.

## The gate

There is no aggregate `check` script in this repo — only two of the family's
fourteen repos have one. CI runs exactly two commands, and `test.yml` hands
them to `family-ci.yml` as its `run:` block so the two cannot drift:

```
npm run lint
npm test
```

| Step | What it is |
| --- | --- |
| `npm run lint` | `eslint .` over `index.mjs`, `bin/`, `module-graph/`, `tools/`, `test/`. `test/fixture-kit/**` is ignored and must stay ignored: those files are deliberately malformed generator INPUTS. |
| `npm test` | `node --test` over **eleven explicitly named files** — `test/test.mjs`, `test/tooling.test.mjs`, `test/claude-md-sync.test.mjs`, `test/maintenance-sync.test.mjs`, `test/family-liveness.test.mjs`, `test/maintenance-doc-check.test.mjs`, `test/sanitizer-policy-sync.test.mjs`, `test/module-graph.test.mjs`, `test/workflows.test.mjs`, `test/dependabot-merge.test.mjs`, `test/land-bot-pr.test.mjs`. 345 cases, ~15 s. One of them needs the network: the nested `release.yml` pin is checked against GitHub, and fails when GitHub cannot be asked. |

Three properties of that gate matter more than the list.

- **`npm test` names its files; it does not glob.** A new `test/*.test.mjs`
  that is not added to the `test` script simply never runs, in CI or locally,
  and nothing says so. `test/workflows.test.mjs` now holds the named list
  equal to the files on disk.
- **`npm ci --ignore-scripts`, from the committed lockfile** (since
  2026-11-13, 0.23.0 — FAM-11). Until then `package-lock.json` was gitignored
  and CI ran `npm install`, so the dev tree resolved fresh, install scripts
  and all, on every run, and `npm audit` had nothing to audit. The lockfile
  is what `audit` and `audit-signatures` (both on in `test.yml`) read.
  `esbuild` must be installed before the suite: the tree-shaking tests
  import `index.mjs` directly and it resolves esbuild lazily — its
  postinstall is a launcher swap it works without.
- **family-ci adds three checks no local command here can run**, and skips
  five others. Measured on run 35681572086: the CLAUDE.md family-conventions
  check runs (`claude-md-check` defaults true); the `vendor:sync` /
  `vendor:check` parity step runs and reports *"scripts absent - skipped"*;
  the version-bump guard is a separate job that runs on `pull_request` —
  and, since the 2026-09-22 sweep, on `workflow_dispatch` too, diffing
  against the default branch, because the family merges on a green
  dispatch. Skipped here: the second checkout, Python, the kit-pin
  pre-flight, the shipped-dependency audit, and the family-tooling cleanup.

**Self-validation works, and it works for a reason worth writing down.**
`family-ci.yml` decides whether to clone vendor-cli beside the caller with
`github.repository == 'jsvolos63/vendor-cli'`. This repository's canonical name
is `jsvolos63/Vendor-cli`, with a capital V. It matches anyway — GitHub Actions
compares strings case-insensitively — and that is not an assumption: on run
35681572086 both the second `actions/checkout@v5` step and *Remove family
tooling checkout* concluded **skipped**, which only happens when the equality
holds. So a PR here validates against its own canonical text and its own
tooling, not `main`'s, exactly as the header comment claims. If that ever
changed, the family gates (what runs from `$JFS_VENDOR_CLI_DIR`) would run from
a second checkout of this repo at `job.workflow_sha`, and `npm run lint` and
`npm test` would stay in the workspace. GitHub documents a `uses: ./…` call as
running at the caller's own commit (read on 2026-12-25, not measured in a run),
so the PR would still be tested against itself.

## Blast radius — what this repo delivers, and to whom

This is the section that makes a change here different from a change anywhere
else in the family. Counts verified by grep across the sibling checkouts on
2026-09-22.

| What ships | To | Delivered by | Dogfooded here | How a break shows up |
| --- | --- | --- | --- | --- |
| `.github/workflows/family-ci.yml` | 14 consumer repos | each caller's `uses: …@<sha> # vX.Y.Z` pin (since 2026-11-13, FAM-2; `@main`, immediately, before), rolled by Dependabot's monthly `github-actions` entry behind the 7-day cooldown — and the workflow checks THIS repo out at that same commit for its tooling | yes, `test.yml` (`uses: ./…`) | loud, when the pin rolls: the Dependabot pin PR goes red in that consumer. A caller still at `@main` is instant and total, as before. |
| `.github/workflows/kit-pin-bump.yml` | 13 consumer repos | the same pin; the write job checks this repo out at that commit and calls `land-bot-pr` from it | **no caller exists here** | silent, for a month at a time: a scheduled run on a page nobody opens — and the pin PR, which only parses. |
| `.github/workflows/release.yml` | 10 consumer repos, and this file's own `kit-pin-bump.yml` (a release-SHA pin, the one nested call that can be neither local nor an expression) | the same pin | yes, `release-self.yml` | silent: a version ships untagged and nothing says so. |
| `.github/workflows/dependabot-merge.yml` | 14 consumer repos | the same pin | yes, `dependabot-merge-self.yml` | silent: bot PRs stop merging and simply accumulate. |
| `.github/actions/land-bot-pr` | the bump's write job (from its checkout of this repo at the workflow's own commit) and BearsMockDraft's two refresh crons (`…/land-bot-pr@<sha> # vX.Y.Z`) | the checkout, or the pin | `test/land-bot-pr.test.mjs` runs its scripts | a stuck bump or a stale Bears refresh, reported by the monitor. |
| `family/family-conventions.md` | 14 CLAUDE.md files | `jfs-claude-md-sync`, checked against the vendor-cli commit the consumer's `uses:` pin names (since 0.23.0; **main** before) | yes | loud, one consumer at a time: its `claude-md-check` goes red on the PR that rolls its pin to the release carrying the edit, until it is re-synced. While the gate read main it was every consumer the moment this merged — twice, thirteen repos at once the second time; the third edit (2026-10-01) was re-synced in the same session. |
| `family/maintenance.md` | every MAINTENANCE.md with `maintenance-check: true` — all thirteen consumers by 2026-10-01 | `jfs-maintenance-sync`, checked against the same pinned commit; since 0.22.0 the kit-pin bump carries it too, as it carries CLAUDE.md | yes | the same shape and, now that every consumer has opted in, the same reach. The input still defaults false so a repo joining the family is not red for a file it has not written. |
| `family/sanitizer-policy.json` | `news-kit/index.js` marker regions (the only kit that carries any) | `jfs-sanitizer-policy-sync`, plus the generator's own refusal | no — nothing here carries a policy region | loud and fail-closed: the generator refuses to vendor a kit whose source regions drifted, so every consumer's `vendor:check` stops rather than shipping. |
| `index.mjs` — the vendoring generator | 33 committed vendored copies across 8 consumers | the consumer's `@jfs/vendor-cli` **pin**, or a kit's own pin (a kit's vendor shim resolves the CLI from *inside* the kit) | yes, against `test/fixture-kit/` | the worst case in this repo: exit 0, a plausible file, a `ReferenceError` at load in a browser. `vendor:check` cannot see it, because regeneration repeats the bug. |
| `module-graph/` — the buildless link gate | 5 suite files in 4 repos | the consumer's pin | yes, `test/module-graph.test.mjs` | red in those four repos' suites. |
| `bin/` — six bins | every repo's npm scripts and both family gates | pin, or a bare checkout in family-ci | partly | varies by bin. |

Three consequences to hold on to.

- **A workflow edit needs a release, or it reaches nobody.** Since 0.23.0
  every consumer calls the four workflows and the shared action at a release's
  commit. `release-self.yml` tags only a version it has not tagged before, and
  Dependabot's monthly `github-actions` entry proposes only releases, behind
  the 7-day cooldown. So **any PR that changes a consumer-facing workflow or
  action bumps the version** in the same PR. The version guard will not ask:
  `.github` is left out of `version-guard-paths` on purpose, because every
  Dependabot PR that rolls an action pin here would go red on it. The monitor
  asks instead, once such a change has waited three days. A fix that cannot
  wait for Dependabot is pinned by hand, one PR per consumer. There is still no
  canary: the first run after a consumer's pin rolls is the test, and the
  rollback is its old pin.
- **Changing an input's DEFAULT retargets repos that never asked.**
  `family-ci.yml`'s `node-version` default and `kit-pin-bump.yml`'s both read
  `'22'`, and a caller that passes neither input rides them. This is also why
  `node-version-file` (on both of those workflows now) and
  `maintenance-check` are opt-in with inert defaults rather than "use it if
  it exists". `test/workflows.test.mjs` holds the two defaults equal to each
  other and at or above `engines.node`, but deliberately NOT to this repo's
  `.nvmrc`.
- **A canonical-text edit and every consumer's re-sync are one piece of work,
  in one session.** Since 0.23.0 the gates read the commit the consumer's
  `uses:` pin names, not `main`, so merging the text here reddens nobody that
  day. Each consumer goes red later, on the PR that rolls its pin, and that PR
  stays open until the block is re-synced. The re-sync PR therefore moves the
  `uses:` pins to the new release too: a block newer than the pin fails the
  same check (measured 2026-12-25, today's block against 0.22.6's tooling). The
  monthly bump is a backstop, not the delivery. CLAUDE.md records this twice
  already.

## This repo's cross-file invariants

The pairs held in step by remembering rather than by reasoning. The prose-only
rows are the monthly sweep's work and the mechanization backlog.

| Invariant | Files | Gated by | What breaks when they drift |
| --- | --- | --- | --- |
| The two marked-block marker pairs must never be a substring of one another | `index.mjs` `FAMILY_START`/`MAINT_START` | **`test/maintenance-sync.test.mjs`** | one synchronizer finds the other's block and eats it. |
| Every picked export's local is still declared under its own name after the shake | `index.mjs` post-bundle gate | **`test/test.mjs`** (fail-closed refusal) | an esbuild rename ships a global surface map pointing at a name that does not exist. |
| A kit source's policy regions match the canonical JSON | `family/sanitizer-policy.json` ↔ the kit's `index.js` | **the generator itself**, plus news-kit's own `policy:check` | a drifted security constant is vendored into three browser-shipped sanitizers. |
| The canonical texts ↔ the 14 CLAUDE.md / opted-in MAINTENANCE.md blocks | `family/*.md` | each consumer's family-ci | consumers red. Gated *there*, invisible *here*. |
| `version-guard-paths` ↔ what `files` actually ships | `test.yml` ↔ `package.json` `files` | **`test/workflows.test.mjs`** | a change to `module-graph/`, which consumers import through the pin, lands with no version bump. It had been papered over by hand (`v0.21.5`) until the 2026-09-22 sweep added `module-graph` to the guard. |
| The Node version | `.nvmrc` (22) — read by `test.yml` and, since the sweep, by `family-liveness.yml`; `engines.node` (`>=22`); the `family-ci.yml` and `kit-pin-bump.yml` defaults (`'22'`) | **`test/workflows.test.mjs`** | CI, the monitor and the declared floor diverge. `engines.node` sat at `>=18`, EOL since April 2025, until the sweep. |
| The bump's untrusted steps never hold a write token | `kit-pin-bump.yml`: the job that runs `inputs.install-command` / `vendor-sync-command` / `check-command` is `permissions: contents: read`; only the job that applies the patch, opens the PR and merges has write, and it runs no `npm`/`npx`/`inputs.*` command | **`test/workflows.test.mjs`** ("runs every untrusted command under a read-only token"), each half shown to fail on a mutated copy | a compromised kit commit executing in the monthly bump with `contents: write` in twelve repos at once — the family audit's FAM-1. The split is the boundary; the pin still resolves from HEAD unreviewed. |
| The two reusable workflows' check steps must both export `GITHUB_TOKEN` | `family-ci.yml` "Run checks" ↔ `kit-pin-bump.yml` "Run the repo's CI checks against the bumped tree" | **`test/workflows.test.mjs`**, beside the comment in each | the exact five-week JFS-Sports outage: the same `check-command` passes in CI and dies in the bump on `fatal: could not read Username`. |
| A caller's `workflows: [Test]` ↔ `test.yml`'s `name: Test` | `release-self.yml`, `dependabot-merge-self.yml` ↔ `test.yml` | **`test/workflows.test.mjs`** (here only; each consumer's pair is still prose) | the `workflow_run` trigger silently never fires: no releases, no Dependabot merges, no error. CLAUDE.md records that the name is `Test` in the kits, `Tests` in JFS-Sports and `CI` in the apps, so it cannot be defaulted. |
| `npm test`'s named files ↔ `test/*.test.mjs` on disk | `package.json` ↔ `test/` | **`test/workflows.test.mjs`** | a test file that never runs, silently. |
| A consumer bot PR labelled `hold` ↔ a `#<number>` naming it in that repo's MAINTENANCE.md, repo-specific half | the label on GitHub ↔ the consumer's `MAINTENANCE.md` (the deferred table the protocol's "hold it — visibly" asks for) | **`tools/family-liveness.mjs`, daily** — an unbacked label is a finding, a missing or unreadable file is could-not-check; the rule itself by **`test/family-liveness.test.mjs`** | a label becomes a silent mute. The record is what makes a hold a decision rather than a way to stop hearing about a PR. |
| A grouped Dependabot update carrying a direct production dependency waits for a session; an ungrouped one (a security update) or an `indirect` one does not | `dependabot-merge.yml`'s merge step ↔ Dependabot's commit metadata (`dependency-type`, `dependency-group`) ↔ each consumer's `dependabot.yml` groups | **`test/dependabot-merge.test.mjs`** — the step's real script against a fake `gh`, each branch mutation-checked; the consumers' grouping is **prose only** (the canonical Dependencies text), except John's News, whose `scripts/drift.mjs` #9 holds its own | a production release auto-merges and deploys into the functions holding the keys (FAM-4) — or, if a consumer's dependabot.yml stops grouping minor/patch, production version updates arrive ungrouped and merge as if they were security updates. A held major that a session lands by hand is retargeted by Dependabot as a patch-titled, still-ungrouped PR; the step reads `update-type: version-update:semver-major` from the metadata so that one stays held too (the 2026-10-07 case in the test). |
| A grouped development update waits too when its `package-lock.json` moves a production entry; a lockfile that cannot be read reds the run | `dependabot-merge.yml`'s merge step ↔ `package-lock.json` at the PR's merge base and head (0.24.1) | **`test/dependabot-merge.test.mjs`**, each branch mutation-checked | a package production installs is changed by a PR whose metadata names only development dependencies, and merges unread (John's News #132, market-monitor #512 and #519). |
| The bump's nested `release.yml` pin ↔ the release its comment names, and that release's inputs and secrets | `kit-pin-bump.yml`'s `release` job ↔ this repo's tags on GitHub | **`test/workflows.test.mjs`**, over the network; "no such commit" and "could not ask" are different failures | a pin to a commit that does not exist, or a call that passes an input the pinned release does not declare: GitHub refuses the workflow, and every caller's monthly bump stops at once. |
| The monitor's list of consumer-facing workflows ↔ the files with `workflow_call` | `tools/family-liveness.mjs` `CONSUMER_WORKFLOWS` ↔ `.github/workflows/` | **`test/family-liveness.test.mjs`** | a fifth reusable workflow could change and never be released, and the monitor would not count it. |
| The 15-repo roster and the 5-kit package map in the monitor ↔ the real family | `tools/family-liveness.mjs` `REPOS`, `KIT_REPO_BY_PACKAGE` ↔ CLAUDE.md's "five kits / kit #6" count | **prose only** | a repo joins or leaves and the monitor never looks at it — the enumerated list is deliberate (reviewable in a diff), which means it is also forgettable. It happened: availability joined on 2026-10-16 and was added to `REPOS` only on 2026-11-06, after its kit-pin bump had failed on every run in between with nothing reporting it. |
| README's numbered job list ↔ the six bins | `README.md` ↔ `package.json` `bin` | **`test/workflows.test.mjs`** (every bin named) | it had drifted: README said the package "owns five jobs" and named neither `jfs-sanitizer-policy-sync` nor `jfs-maintenance-sync`, and `package.json`'s `description` omitted the sanitizer-policy sync. Both fixed in the sweep. |

**`test/workflows.test.mjs` reads the workflows.** Until the 2026-09-22
sweep no test here read a line of YAML, and four workflows carrying the upkeep
of fourteen repositories were validated only by being executed — three of them
here, `kit-pin-bump.yml` nowhere. It parses every file, holds every input read
to one declared (and every declared one to a read), every caller's `with:` to
the called workflow's inputs, every `steps.` / `needs.` reference to something
that exists, and the step shapes above. It cannot prove a workflow *runs*:
`kit-pin-bump.yml`'s first execution after any edit is still a consumer's.

## What nothing watches

| Thing | Belongs to | How it fails | What watches it today |
| --- | --- | --- | --- |
| The `FAMILY_READ_TOKEN` PAT | GitHub, and it expires | `tools/family-liveness.mjs` exits **2** (could-not-check), the run goes red and the issue body is prefixed with "The check could not complete" | the monitor itself — but only once it is running. Its own absence, or the workflow failing to start, is watched by nothing. Nothing in this repository can assert the secret exists. |
| The 13 consumers' *push and PR* CI | each consumer | red `main`, red PRs, Dependabot merges blocked | **the monitor, daily.** Since the sweep `family-liveness.mjs` reports the newest non-scheduled run of each workflow on every default branch when it is red, and every open bot PR that is red or conflicted — except one held on purpose (label `hold` plus a `#<number>` in that repo's MAINTENANCE.md), which it lists as held. A session's own red PR is still nobody's to notice, and a canonical-text edit here still reddens each consumer when its pin rolls, up to a day before the daily run says so — the re-sync in the same session remains the real control. |
| "Allow GitHub Actions to create and approve pull requests" in each consumer | a per-repo GitHub setting, in no file anywhere | the bump pushes `auto/kit-pin-bump` and cannot open a PR | the monitor's stranded-branch question — but only *after* a bump has already been stranded. In a repo whose pins never move there is no push, no stranded branch, and no signal at all. |
| Dependabot alerts and Dependabot security updates in each repo | two per-repo GitHub settings, in no file anywhere | an advisory raises no alert and no security PR; the first sign is a red audit gate, which stops every bot merge there. Found off in seven repos by the review of 2026-12-25; turning them on is the owner's | **the monitor, daily, since 0.24.1**, for alerts: a repo that has them off is a finding. **Proven for the monitor's own token** on its first run after 0.24.1 (dispatched 2026-12-25, run 51828431288): it read `✗ off` for exactly the seven, John-s-News, availability, news-kit, pwa-kit, Netlify-kit, fetch-kit and vendor-cli, and `not off` for the other eight. If `FAMILY_READ_TOKEN` is ever replaced, a repo known to be off is how to prove the new one: all fifteen reading `not off` can also mean the token cannot see. Nothing watches the second setting, so turn both on together. |
| A workflow or action consumers call, changed here with no version bump | this repo | it merges green, is never tagged, and reaches nobody while reading as delivered | **the monitor, daily, since 0.24.1**: main against the newest `v` tag, a finding after three days. The bump's own nested `release.yml` pin does not count, since Dependabot rolls it after every release. |
| `peter-evans/create-pull-request`, SHA-pinned at `5f6978faf089d4d20b00c7766989d076bb2fc7f1` (v8.1.1) | a third party | its next major, or a moved tag on its account | Dependabot's monthly `github-actions` entry, and `test/workflows.test.mjs`, which refuses a third-party `uses:` that is not a full SHA with a `# vX.Y.Z` comment. The step's first execution after a bump is still the consumers' monthly run on the 2nd, once their pin has rolled to the release carrying it. |
| `esbuild`'s reprint | upstream | a version bump changes the BYTES of every narrowed vendored copy in eight consumers | Dependabot watches the version, and since 0.22.0 an `esbuild` minor/patch is a grouped production bump that waits for a session instead of auto-merging. **Nothing watches the output.** The 0.25.10 → 0.28.2 bump (#53) was auto-merged as a minor/patch group member and shipped with **no vendor-cli version bump at all**, because `version-guard-paths` does not include `package.json` — the session that merges the next one should bump the version by hand. |
| GitHub Actions platform semantics | GitHub | this repo's design rests on five of them: a `GITHUB_TOKEN` push fires no workflows; `workflow_run` fires for any branch and for fork PRs; `setup-node` prefers a non-empty `node-version` over `node-version-file`; string `==` ignores case; in a reusable workflow the `github` context (so `github.workflow_sha`) is the CALLER's and the `job` context carries the CALLED workflow's `workflow_sha` (measured 2026-11-13 on FlightCheck run 43414050010 — it is what the tooling checkout reads, and `test/workflows.test.mjs` pins the shape) | nothing. Each is recorded in a comment beside the code that depends on it, which is the best available substitute. |
| The npm registry and GitHub codeload for `github:` installs | third parties | every consumer's install fails loudly | nothing, and nothing needs to. |

## Cost and quota exposure

No paid API, no upstream data feed, no deploy, no key of any kind in this
repository. Two things it can spend, and one it spends in other people's
repos.

- **Actions minutes, doubled on purpose and by accident.** `test.yml` triggers
  on `push` with no branch filter *and* on `pull_request`, so every push to a
  PR branch runs the suite twice (measured: runs 210/211 and 212/213 are the
  same two Dependabot commits). Each run is ~25 s wall clock with a
  `timeout-minutes: 20` ceiling, so the waste is small and the duplication
  buys branch coverage for pushes that never become PRs. Worth knowing before
  reading the run count.
- **The GitHub REST API budget of the monitor.** `family-liveness.mjs` makes
  ten calls per repo (four runs lists — scheduled, then push, dispatch and
  `workflow_run` on the default branch — plus `auto/*` refs, open PRs,
  `package.json`, the repo, its workflow inventory and its Dependabot alerts
  switch), two more for this repo (its tags, and main against the newest) and
  one per unreleased commit up to the first that changed a consumer-facing
  file, two per open bot PR
  and per open non-draft PR anyone else opened (the ready check),
  one `MAINTENANCE.md` read per repo that has a `hold`-labelled bot PR (and
  none in any other; labels come on the PR list it already reads), ten for
  the five kit HEADs, and one `compare` per pin not at HEAD (whose commit list
also dates the oldest commit the pin lacks, for `pinVerdict` — no extra
call) — order
  200 calls per daily run against a PAT's 5,000/hour. Each call carries
  `AbortSignal.timeout(20_000)` and the job carries `timeout-minutes: 15`.
  There is no caching and no conditional-request handling; at family scale
  there does not need to be.
- **The real cost of a change here is other repos' CI.** An edit to a
  canonical text obliges thirteen consumer CI runs plus thirteen re-sync
  commits. An edit to `family-ci.yml` is validated by thirteen repos whether
  or not that was the intent. Budget the session, not the minutes.

## Generated and baked

Nothing in this repository is generated. It is the one repo in the family with
no vendored copy, no stamped constant and no baked dataset — `npm run lint`
and `npm test` are the whole of it, and `git status` is honest.

What must never be hand-edited is this repo's **output**, elsewhere:

| Never hand-edit | Regenerated by |
| --- | --- |
| the 33 committed vendored kit copies across 8 consumers | each kit's `jfs-<kit>-vendor` bin → `runVendorCli` |
| the family-conventions block in 14 CLAUDE.md files | `jfs-claude-md-sync` |
| the family-maintenance block in every MAINTENANCE.md (including this file, below the marker) | `jfs-maintenance-sync` |
| `news-kit/index.js`'s `@jfs-sanitizer-policy:` regions | `jfs-sanitizer-policy-sync` from `family/sanitizer-policy.json` |
| consumers' stamped version constants | `jfs-version-stamp` |

Two local rules follow. `package-lock.json` is committed (since 0.23.0 — it
was gitignored, deliberately, until the family audit's FAM-11 named the
cost: a dev tree resolving fresh with install scripts on every CI and bump
run, and nothing for `npm audit` to read); `npm install` refreshes it when a
dependency moves, and CI installs from it with `npm ci --ignore-scripts`.
And this repo runs its own stamper on nothing: there is no `versionStamp`
block, so the version in `package.json` is bumped by hand and the only thing
checking it is family-ci's version-bump job, on pull requests and dispatches.

## Deferred and stuck

**Security work this repo owns** (the family audit of 2026-09-26, whose
family-wide findings live in every app's SECURITY_AUDIT.md; this repo has no
audit file of its own, so its share is tracked here):

| Finding | What it asks of this repo | Status |
| --- | --- | --- |
| FAM-1 (a) | run the bump's untrusted steps under a read-only token | **done**, 0.21.10 (#63): `prepare` is `contents: read`, the write job runs no repo code |
| FAM-1 (b) | branch protection on `main` here and in the five public repos, with a bot identity whose PRs fire CI (a "require green CI" rule would otherwise block the bump's own merges) | **in progress, 2026-11-05.** Protection is on in every repo since 2026-11-02 (both `family-ci` checks required, admins exempt), and since then GitHub has refused every merge made with the default token, even signed with green CI on its head (Netlify-kit #59, BearsMockDraft #236). The bot identity is the owner's GitHub App `jsvolos63-family-bot`, installed on every repo. Since 0.22.4 `land-bot-pr` opens and merges as the App wherever the repo holds `FAMILY_BOT_APP_ID` and `FAMILY_BOT_PRIVATE_KEY`, under a token minted for that one repo with `contents` + `pull-requests` write. The key reaches only a job that has run nothing from the repo. Proven end to end on 2026-11-05: Netlify-kit's dispatched bump opened #63 as `jsvolos63-family-bot[bot]`. The dispatched CI went green at 16:15:43 UTC and the App merged it at 16:16:00. The squash commit is verified, and the App's push fired `pull_request` CI with no approval gate. Its merge fired CI and the Release workflow on main, which a default-token merge never did. Every `land-bot-pr` caller now forwards the two secrets when its repo holds them. Netlify-kit was the only repo that held them until later on 2026-11-05, when the owner added them to all fifteen repos that call these workflows. A repo without them keeps the default token, and a session or the owner merges its green bot PRs. Since 0.22.5 `dependabot-merge.yml` merges as the App on the same terms, with the same token, and every Dependabot caller passes the two secrets. Its first real run is the next Dependabot PR in a repo holding them, and its step log names the identity it merged as. |
| FAM-1 (c) | resolve signed tags, not each kit's default-branch HEAD, in `bumpKitPins` | open |
| FAM-1 (d) | `auto-merge: false` for news-kit and pwa-kit (browser-shipped) in the eight apps | **closed by owner decision, 2026-11-01: not taken.** Auto-merge stays on for the news-kit and pwa-kit bumps in every app, so a kit change must still be safe to land unread in every consumer |
| FAM-1 (e) | a diff tripwire in the bump: refuse a re-vendor that touches a sanitizer-policy region, adds `eval`/`Function`/`innerHTML`/`importScripts`, or grows past a size delta | open — the bump refuses only paths today: a patch touching `.github/` or `.claude/` is refused in `prepare` and again in the write job after `git apply` (2026-11-05) |
| FAM-2 | pin consumers' `uses: …@main` and family-ci's tooling checkout to a tag or SHA, rolled by the bump or Dependabot | **done here, 0.23.0 (2026-11-13):** family-ci and the bump check this repo out at `job.workflow_sha`, GitHub's record of the commit it fetched the called workflow from (measured on FlightCheck run 43414050010: the `job` context carries the CALLED workflow's `workflow_sha` / `workflow_ref` / `workflow_repository` / `workflow_file_path`; `github.workflow_sha` is the caller's; the run API is refused under contents: read); the bump calls `land-bot-pr` from that checkout instead of `@main`, and its one nested call, `release.yml`, is a release-SHA pin Dependabot rolls. The consumer half — each caller's `uses:` moved to `@<sha> # vX.Y.Z` — lands one PR per repo in the same session; a caller still at `@main` gets the commit main resolved to and a `::warning::`. Proved in consumer run logs before the merge (the checkout step fetches the SHA; the proof step prints it). |
| FAM-4 | production dependencies wait for a session; cooldown | **done here**, 0.22.0: `dependabot-merge.yml` holds grouped direct-production updates, and since 0.24.1 a grouped development update whose lockfile moves a production entry; cooldown and the production group are in this repo's dependabot.yml, and the consumers' were re-synced the same day |

**The service-worker convention changed under seven apps.** Since 0.22.0
the canonical Service-worker-updates text names one mechanism — the waiting
worker — because the activate-on-install alternative it used to allow is not
swap-free (market-monitor measured it in Chromium, #449). Surf-Tracker,
BearsMockDraft, FlightCheck, John's News and Weather run pwa-kit's
`createServiceWorker` default (`skipWaiting: true`), and Art-Gallery- and
Zepbound- hand-roll the same model; each moves to `skipWaiting: false` plus a
pill that reads `registration.waiting` at tap time, one app per PR, with a
version bump and a production deploy each. pwa-kit keeps the old default on
purpose: flipping it would switch all seven at once through an unreviewed
weekly bump, and a pill that just reloads never activates a waiting worker.

**What the 2026-09-22 Actions majors owed after merge — observed.** On
2026-09-28 every consumer's scheduled bump ran 0.21.10's two jobs on
`peter-evans/create-pull-request` 8.1.1 and `actions/checkout` v7, opened its
PR, merged it and, where the caller asks, tagged it (e.g. Weather #159 as
`v1.35.8`, JFS-Sports #726 as `v2.41.13`); `release-self` has run here on
checkout v7 for every tag since `v0.21.8`. The two log-level checks — no
Node 20 deprecation warning, and BearsMockDraft's "Resolved .nvmrc as 24" —
were not read from the logs. Zepbound-'s CI is the one `setup-python` caller.

Not deferred, just not done: `esbuild` is exactly pinned at `0.28.2`;
`npm audit --audit-level=high` over the WHOLE tree reports **0
vulnerabilities** since 0.23.0 (it reported four moderate, all `minimatch`
10.x under `eslint` 10 — GHSA-g3hv-75wg-m249, fixed only in 11.x, which
eslint 10 does not yet ask for; the `overrides` entry below is the fix). One
merged-but-undeleted session branch, `land-bot-pr-app-token` (#78, merged
2026-11-05), sits on this remote; it is an ancestor of `main` and harmless,
and deleting it is the owner's call. There is no stranded `auto/*` branch
here and there never will be.

## What looks like cruft and is load-bearing

- **`package.json`'s `overrides.minimatch: "^11.0.5"`.** eslint 10 asks for
  `minimatch ^10`, whose every release carries GHSA-g3hv-75wg-m249 (DoS
  through globparts amplification; dev-only here, and fed only this repo's
  own patterns, but the whole-tree audit `test.yml` runs since 0.23.0 fails
  on nothing less than clean). The override is a RANGE, so a later 11.x
  security fix can land, and the lockfile pins 11.0.5 — the newest release
  that was seven days old when it went in (the family's cooldown; 11.0.6–8
  were two days old). Verified by behaviour, not by trust: eslint lints the
  identical 23 files, still reports a seeded violation and `npm audit`
  reports 0. Drop it only once eslint itself asks for `^11`, and then with
  the same check. (JFS-Sports' JFS-11 is the same override, `^11.0.4`.)
- **`linkProbe`'s two `meta:` cases, in five consumer suites.** A linker that
  returned `ok: true` for everything would satisfy every other assertion in
  all of them at once. Deleting the probes as redundant is deleting the only
  thing that proves the gate can fail.
- **`followDynamic` off by default.** Following `import()` can only *add*
  reached modules, which loosens an orphan check and tightens a stray check.
  It is the caller's decision, not a sensible default. One consumer needs it.
- **Exit 2 everywhere, distinct from 0 *and* from 1.** `jfs-check-kit-pins`,
  `tools/family-liveness.mjs` and `tools/maintenance-doc-check.mjs` all
  separate "could not check" from "clean" and fail closed. Collapsing any of
  them into a boolean is the one change that would make a monitor worse than
  no monitor, and `test/family-liveness.test.mjs` pins it.
- **The generator's loud refusals.** A non-declaration top-level statement, a
  missing `;`, a `}` followed by `/`, destructuring in a later declarator,
  marker text surviving outside a strippable comment — each aborts generation
  with a message. They look like paranoia about malformed input. They are the
  residue of six silent-drop bugs found in one release (0.13.0), whose failure
  mode was exit 0 plus a plausible file plus a `ReferenceError` in somebody's
  browser.
- **`esbuild` exact-pinned, resolved lazily.** Exact because narrowed output
  must be a pure function of (source, picks) for any consumer's
  `vendor:check` to mean anything. Lazy because the stamper and bumper bins
  must not load a bundler to rewrite a string. A caret and a top-level import
  are each a regression, not a tidy-up.
- **A full surface is never shaken.** Verbatim source, byte for byte, which is
  why re-pinning this CLI is not a re-vendor event for a full-surface copy.
- **`test/fixture-kit/**` is lint-ignored.** The fixtures are deliberately
  malformed so the refusals above can be tested. Linting them would report
  their entire purpose as errors.
- **The doubled branch guard in `release.yml`, and the head-repository check
  beside it.** `workflow_run` fires for a CI run on any branch *and* for a
  fork PR's run, so `head_branch == default_branch` alone would let a fork
  whose branch is named `main` get a release tagged from its own
  `package.json`. Both halves are needed. So is treating "the tag exists now"
  as success after a failed create: the goal is the tag, not the credit.
- **`maintenance-check` defaults false while `claude-md-check` defaults
  true.** Not an inconsistency. Both gates go red on an edit made here; the
  one whose file some repos have not written yet must not redden them for it.
- **`jfs-maintenance-sync` refuses to create `MAINTENANCE.md`.** Its twin
  happily appends to a CLAUDE.md that lacks a block. A file holding only the
  family block would pass the gate while documenting nothing — the hollow pass
  the protocol itself forbids. Write the repo-specific half first.
- **The monitor reading a consumer's `MAINTENANCE.md` to honour a label it
  could simply trust.** A `hold` label mutes a bot PR only when that repo's
  own half of `MAINTENANCE.md` names it as `#<number>`; without the record it
  is a finding. It looks like belt and braces. Trusting the label alone would
  hand any session a silent mute for exactly the PRs question 4 exists to
  surface — and one that outlives the reason for it, since nothing asks a
  label why it is still there.
- **`tools/family-liveness.mjs` is dependency-free and runs without an
  install.** A broken lockfile must never be able to blind the monitor. The
  enumerated `REPOS` list is deliberate for the same reason a discovery step
  would be dangerous: a repo that silently drops out of a discovered list is
  the exact failure this script exists to catch.

## Diagnosis — it is broken and I do not know why

Fastest-resolving first.

1. **A consumer went red on the PR that rolls its vendor-cli pin.** Almost
   always one of the two canonical-text gates. The consumer's failing step
   names itself: *Check CLAUDE.md family conventions are in sync* or *Check
   MAINTENANCE.md …*. Both read the vendor-cli commit the consumer's `uses:`
   pin names, so the fix is to re-sync that repo on that PR's branch, against
   a checkout of this repo at the pinned release. From the consumer's root:

   ```
   node /path/to/Vendor-cli/bin/claude-md-sync.mjs
   node /path/to/Vendor-cli/bin/maintenance-sync.mjs
   ```

2. **A consumer's `maintenance-check` fails on a claim, not on the block.**
   That is the second gate. Run it where the doc lives and read the findings:

   ```
   node /path/to/Vendor-cli/tools/maintenance-doc-check.mjs
   ```

   It exits 1 on a false claim and **2** when it could not check at all. A
   deliberate mention of something absent belongs in that doc's
   `<!-- maintenance-check:allow` block *with a reason after `#`* — an entry
   without one is itself a finding.

3. **A consumer's `vendor:check` is red and nothing was vendored.** Either the
   sanitizer-policy gate refused the generation (a kit source whose marker
   regions drifted from `family/sanitizer-policy.json` — fix the kit and
   re-sync, never the emitted copy), or the pinned generator changed its
   output. Both are fail-closed by design; neither is fixed by editing a
   vendored file.

4. **A vendored copy loads and throws `ReferenceError`.** The historically
   worst failure here, and `vendor:check` cannot see it because regeneration
   repeats the bug. Reproduce against `test/fixture-kit/` first; the
   post-bundle gate and the refusals listed above are where to look.

5. **CI green here, red there, same command.** Compare the two check steps of
   `.github/workflows/family-ci.yml` and `.github/workflows/kit-pin-bump.yml`:
   both must export `GITHUB_TOKEN`, because both checkouts use
   `persist-credentials: false` and `github.token` cannot be interpolated in a
   caller's `with:` block. That asymmetry cost JFS-Sports four silent weeks.

6. **A `workflow_run`-triggered workflow never fires.** Check that the
   caller's `workflows:` list matches the CI workflow's `name:` *exactly*
   (`Test` here). A mismatch produces no runs and no error anywhere.

7. **The version-bump job failed.** `version-guard-paths` is
   `index.mjs bin family tools module-graph` and the job runs on pull requests
   and dispatches. A change to any of those with no `package.json` version
   bump fails there and nowhere else — in particular, not on the push run
   that preceded it.

8. **The family's automation stopped.** An open issue #60 means the last
   run found something — a healthy run closes it. Run the monitor by hand
   before reading anything else:

   ```
   FAMILY_READ_TOKEN=<pat> node tools/family-liveness.mjs
   ```

   Exit 0 healthy, 1 needs a session, **2 could not check** — treat 2 as "I
   have learned nothing", never as health. Without a token it exits 2 and says
   so. The Actions page is <https://github.com/jsvolos63/Vendor-cli/actions>;
   read it **per workflow**, because a scheduled failure appears on its own
   page and nowhere else. A finding that a bot PR is "held without a recorded
   reason" means it carries the `hold` label and its repo's `MAINTENANCE.md`
   names no `#<number>` for it outside the synced block: write the hold into
   that file's deferred table (why, and what would lift it), or take the label
   off. A PR under "Held" is not a finding, so it neither reddens the run nor
   comments on issue #60 by itself: it appears in every run's job summary, and
   in the issue only in a week that has something else to report. Nothing
   re-asks a hold's lifting condition — a stale `#<number>` anywhere in the
   repo half keeps honouring a labelled PR — so that is the monthly sweep's
   dependency-currency step, which walks every outstanding major, not the
   monitor's job. A stale-pin finding now names the kit commit the pin lacks
   and the bump run that should have landed it: read that run first. A
   scheduled workflow shown as `✓ (dispatch)` was last run by hand; its
   scheduled runs since the dispatch are what to watch next.

9. **A bump is stuck in a consumer.** `git ls-remote --heads origin
   'refs/heads/auto/*'` in that repo against its open PR list. Commits with no
   PR means Settings → Actions → General → Workflow permissions does not let
   Actions open pull requests there. That is a setting, not a code fix, and it
   is in no file this repo can read.

## Run log

| Date | Cadence | Outcome |
| --- | --- | --- |
| 2026-12-25 | First run of the monitor at 0.24.1, dispatched by hand; documents only, no bump | **`FAMILY_READ_TOKEN` can see the alerts setting.** The report named exactly the seven repos the review found off. It also showed the 12-02 kit-pin bump red in nine repos: in all nine the job stopped on `npm audit`, over advisories the lockfiles have since moved past, so the 2027-01-02 bump starts from clean trees. None of the kits' `index.js` has changed since the apps last vendored it. |
| 2026-12-25 | Follow-up from the review of the 2026-12-24/25 changes, patch bump 0.24.0 → 0.24.1 | **The Dependabot merge retries a collision and reads the lockfile; the monitor asks two more questions.** (1) `dependabot-merge.yml` tries a merge again, at most four attempts 5 s apart and each with `--match-head-commit`, when GitHub answers "Base branch was modified": two merges collide when Dependabot's PRs go green together, and Weather #185, pwa-kit #66 and availability #17 had stood open and green since 1 December for that one refusal. Any other refusal still fails at once. (2) It holds a grouped development-only npm update whose `package-lock.json` moves a production entry between the PR's merge base and head, read through the API with no checkout, and names what moved in the log, the summary and the digest, which is posted again when the list changes under the same versions. Counted over every repo's main: of 54 such groups merged, three moved one (John's News #132, market-monitor #512 and #519), and 14 ungrouped updates did too, which still merge. A lockfile it cannot read reds the run: neither a merge nor a hold. The real step, replayed read-only on nine of the family's Dependabot PRs, holds market-monitor #519 and #512 and John's News #132 and #150, still holds Surf-Tracker #291 as a major, and merges the other four. (3) `family-liveness.mjs` reports a repo whose Dependabot alerts are off, and a workflow or action consumers call that main has changed and no release carries after three days (this repo only; the bump's own nested pin does not count). Run for real against the family: 88 findings, seven of them new and naming exactly the seven repos with alerts off, and nothing unreleased. That run used a GitHub App's token; what the monitor's own token is told is unproven until its first run after this (see "What nothing watches"). (4) The nested `release.yml` pin is held to the commit it names, over the network, and `release.yml` refuses a version of `undefined` or `null`. (5) The blast-radius section said a workflow edit "needs no pin and no release" and that the gates read `main`, both false since 0.23.0; corrected there, in the opening section, in the diagnosis ladder, in CLAUDE.md and in the comments of the reusable workflows that said the same. Every new test fails on the old code or on a mutation of the new. 315 → 345 tests, lint, actionlint 1.7.11 with shellcheck 0.11.0, both sync checks and the doc check clean. **Not done here:** switching alerts and security updates on in the seven repos is a setting, the owner's; each consumer gets the workflow half when its pins move to this release. |
| 2026-11-14 | Family security hardening, wave 2, minor bump 0.23.0 → 0.24.0 | **`--format css --asset <file>`** in the vendoring CLI, so a kit can ship a stylesheet its consumers link from `'self'` instead of a runtime-injected `<style>` a strict CSP refuses (FAM-7; news-kit's river and source-menu CSS are the first). The asset is a plain lowercase `.css` name in the kit's directory, a regular file, listed in the kit's `files`; it is copied verbatim under a CSS provenance comment, and `--check` holds it like every other copy. 3 new tests (each fails on 0.23.0: the format did not exist); 315/315, lint clean. Consumers adopt it per app in wave 3. |
| 2026-11-13 | Family security hardening, wave 1 (FAM-2, FAM-11, FAM-13 shape) | **The reusable workflows run this repo's code at the commit they were called at, so the consumers can be pinned (0.23.0).** `family-ci.yml`'s tooling checkout took no `ref` and the bump's write job called `land-bot-pr@main`, so a caller pinned to a release would have run an old workflow against main's tooling and handed its write token and the App key to main's action (JFS-Sports run 43338472557). Now a `tooling` step in each reads `job.workflow_sha` — GitHub's record of the commit it fetched the called workflow from; measured first on FlightCheck run 43414050010, where `github.workflow_sha` was the caller's, `github.job_workflow_sha` absent, the run API refused under contents: read, and `job.workflow_sha` the called commit (a first draft parsed the caller's `uses:` line instead) — checks this repo out there, and proves it in the log (`rev-parse HEAD` held to the commit); the bump calls the action from that checkout, excluded from the PR through `.git/info/exclude`; the one nested call, `release.yml`, is a release-SHA pin Dependabot rolls. Also: `permissions: {}` at the top of every workflow with each job's measured grants beside it; the self-callers gate their `workflow_run` jobs (Dependabot's run of this repo; a green non-PR run of this repo), the template every consumer carries; `npm ci --ignore-scripts` is the install default in both reusable workflows and in the bump's two re-installs; `audit` (whole tree) and `audit-signatures` (one retry) join family-ci as opt-in inputs and are on here; `package-lock.json` is committed (FAM-11) and `test.yml` installs from it; the whole-tree audit found four moderate `minimatch` advisories under eslint 10, closed with `overrides.minimatch: "^11.0.5"` (locked at 11.0.5, the newest release past the 7-day cooldown; the lint file set, a seeded violation and the suite are unchanged — see "What looks like cruft"). 307 → 312 tests; the new ones fail on the old files (no `ref`, `@main`, top-level grants, ungated self-callers). actionlint 1.7.11 with shellcheck 0.11.0 clean, one documented ignore for the local action path that exists only at run time. Proved on consumer scratch branches before the merge (run links in the PR). **Not done here:** the 14 consumer pin PRs (next, same session); the canonical texts are untouched, so no consumer is red for them. |
| 2026-11-06 | Family audit follow-up | **The canonical protocol counts fifteen repos (0.22.7).** `family/maintenance.md`'s "Who watches the watchers" said fourteen; availability, added to the monitor in 0.22.6, now also carries a MAINTENANCE.md, so the canonical block is in fifteen repos and the two tool comments that count them (`tools/family-liveness.mjs`, `tools/maintenance-doc-check.mjs`) say so too. The canonical edit and the re-sync of every consumer are one piece of work, per "The canonical family-conventions text": every repo carrying the block is re-synced in the same session, most inside that repo's own audit-follow-up PR. `family/` and `tools/` are version-guarded: 0.22.6 → 0.22.7. |
| 2026-11-06 | Family audit (coherence, reliability, resilience, security, performance) | **availability added to the monitor's `REPOS` (0.22.6).** It joined the family on 2026-10-16 with a kit-pin-bump caller, a Dependabot caller and family CI, and the monitor never read it. Its bump failed on 10-19, 10-26 and 11-02 (`Missing script: "kit-pins:bump"`, fixed by its #9), then on the 11-02 dispatch with "GitHub Actions is not permitted to create or approve pull requests" after pushing `auto/kit-pin-bump`, so the branch was stranded and its netlify-kit pin stayed at `2e9f30f5` (2026-10-12). No report named any of it. The roster row in the invariants table was prose only and said what would happen; it did. The family audit also measured, with no change here: every repo's gate green locally; shipped kit code (`index.js`) byte-identical at every consumer pin and the generator (`index.mjs`, `bin/`) identical at every vendor-cli a pinned kit resolves; both synced blocks current in every repo; every production tree clean under `npm audit --omit=dev`. The canonical `family/maintenance.md` still says "fourteen repos" in "Who watches the watchers"; that sentence is left for the next canonical-text edit, which re-syncs every consumer in the same session. Verified by dispatching `family-liveness.yml` after the merge. |
| 2026-11-05 | Review of the 2026-11-01..05 changes | **The family App's key moves from repository secrets to a `family-bot` environment limited to the default branch (no version bump: `.github/` is not shipped).** Both jobs that hold the key, the bump's `bump` and the Dependabot `merge`, now name `environment: family-bot`. As repository secrets in fifteen repos, five of them public, the key was readable by any workflow pushed to any branch, and it mints write tokens for every family repo. An environment's secrets reach only jobs that name it, and its deployment branch rule keeps them to runs on the default branch: the schedule, a dispatch from main, and the `workflow_run` the Dependabot merge is called from. An environment secret beats a repository secret of the same name, and callers already pass both by name, so no caller changes. A repo without the environment gets an empty one on its first run and keeps reading its repository secrets, so this is safe to merge before the owner's settings step. **Owner step, every repo:** create `family-bot` with deployment branches limited to the default branch, add the two secrets there, then delete the repository-level copies; until then nothing is protected. BearsMockDraft's two refresh `land` jobs call `land-bot-pr` directly and need the same `environment:` line there. New test: exactly these two jobs name the environment and each is the job that reads the key; three mutations, three caught. Tests 306 → 307. |
| 2026-11-05 | Review of the 2026-11-01..05 changes | **The bump's path refusal now runs in the write job too, and covers `.github/` and `.claude/` (no version bump: `.github/` is not shipped).** It ran only in `prepare`, the job that executes the unreviewed code the patch comes from, so that code could rewrite the check or the patch after it. The write job now re-checks the applied patch before the key arrives, where nothing untrusted reaches it. The refusal also widens from `.github/workflows/` to all of `.github/` and `.claude/`. No token permission protects `.github/actions/`, which a workflow on main may run with secrets, and `.claude/settings.json` is the automated sessions' allowlist. A legitimate bump writes neither: the public kits' bumps have touched only `package.json` and `package-lock.json`. New test: the apply step's real script on real patches, with an ordinary bump applying and `.github/actions/`, `.github/workflows/` and `.claude/` each refused. The test that pins the write job's pre-key steps now pins the new script exactly. Three mutations, three caught. Tests 305 → 306, lint clean. |
| 2026-11-05 | Review of the 2026-11-01..05 changes | **`land-bot-pr` retries a failed poll during its CI wait (no version bump: `.github/` is not shipped).** The wait polls the Actions API every 20 seconds for up to `ci-wait-minutes`, under `set -euo pipefail`, so one transient error (a 502, a secondary rate limit) ended the step with the green PR left open and only gh's message in the log. Reproduced against the step's real script with a fake `gh` failing its first call. A failed poll now warns and retries; five in a row (`MAX_POLL_FAILURES`) still fail the step, so a revoked token or a wrong path is not hidden for the whole wait. A failed poll is never read as an answer: in the App wait an empty answer means "no other run unfinished" and lets the merge go ahead. New tests: one failure recovers, repeated failures fail and never read green, a success resets the count, and a failure in the App wait is not taken as "nothing unfinished". Each fails on the old action, and the last one also fails on a mutation that treats the failure as empty. Tests 302 → 305, lint clean. |
| 2026-11-05 | FAM-1 (b): the bump's first App run in a protected-PR repo | **`land-bot-pr` now waits for every CI run on the head under the App (no version bump: `.github/` is not shipped).** With the two secrets in all fifteen repos, a dispatched bump on Weather opened #178 as the App and had its merge refused with "the base branch policy prohibits the merge". Measured: dispatched CI #397 finished about 18:59:08 UTC, the merge ran at 18:59:12, and `pull_request` CI #398 on the same head finished about 18:59:16. Both report the two required `family-ci` checks, so they were still pending. Netlify-kit #63 had the same race and won it only because its 20-second poll landed after its second run ended. Weather requires a PR on `main` and Netlify-kit does not, which could also have explained it, so the failed job was re-run before any code changed. With one run on the unchanged head, the App merged #178 as 4f1fe76 under the same rule. The CI step now takes `IDENTITY` and, under the App only, polls the CI workflow's runs on the head with no event filter until none is unfinished, inside the same `ci-wait-minutes` deadline, then waits one more poll for GitHub's merge state. A default-token PR's `pull_request` run waits for an approval, so that path does not wait. The dispatched run's result still decides the merge. New tests: the wait, a run that never finishes with and without soft-fail, the default token not waiting, and a red dispatched run ending it. |
| 2026-11-05 | Follow-up from the liveness findings (0.22.3) | **Two rules join the family protocol's "Every change", and question 4 grows.** A fix to a scheduled job is verified by dispatching it in the same session, and a change to a setting the automation depends on is verified by one run of each automation it touches. Both came out of this week: Art-Gallery-'s bake fix was left for the 1 January bake, and branch protection went on with no bot run tried. Question 4 now also asks for any PR green and mergeable for over a day and still open, which the monitor reports since 0.22.2, and the protocol names the shared land-bot-pr action. Every consumer's MAINTENANCE.md block was re-synced the same session. |
| 2026-11-05 | Follow-up from the liveness findings (0.22.2) | **The monitor runs daily and reports a green PR left open.** `family-liveness.yml` went from Mondays and the 2nd to `10 8 * * *`: weekly left the Bears refreshes stuck from Tuesday 2026-11-03 with nothing due to say so until the next Monday. The report now ends in a fingerprint of its findings (stable keys, not the wording, which carries ages), and the issue step comments only when it differs from the last report's or that report is a week old, so daily is not a daily comment. Question 4 gained `readyPulls`: any open non-draft PR, bot or person, green and mergeable on its head for over 24 hours (market-monitor #479 sat three days that way). A recorded hold mutes it; a person's PR costs a MAINTENANCE.md read only when it is ready and labelled. Tests: `pullHealth`'s green rule (a bot PR's `action_required` run beside a dispatched success), `readyPulls`, the fingerprint, four end-to-end runs, and the issue step's real bash against a fake `gh`; mutation-checked. 0.22.1 → 0.22.2, because `tools/` ships. |
| 2026-11-05 | Follow-up from the liveness findings | **One copy of the open-test-merge steps.** The kit-pin bump's PR, CI-dispatch and merge steps moved into a composite action, `.github/actions/land-bot-pr`, which the bump's write job and BearsMockDraft's two refresh crons call at `@main`. The copies had drifted: the CI gate reached the bump on 2026-11-02 and not the crons, which then stopped landing data. Behaviour is unchanged for the bump; the merge now also writes a `merged` output. `test/kit-pin-bump-ci.test.mjs` became `test/land-bot-pr.test.mjs`, and `test/workflows.test.mjs` scans the action's own pins and holds every call to its declared inputs. No version bump: `.github/` is not shipped. |
| 2026-11-05 | FAM-1 (b): Dependabot merges as the App | **`dependabot-merge.yml` merges as the family App wherever the repo holds its two secrets (0.22.5).** The workflow declares `FAMILY_BOT_APP_ID` / `FAMILY_BOT_PRIVATE_KEY` as optional `workflow_call` secrets. A step `if:` cannot read `secrets`, so the job env carries `'true'` / `'false'` for each. A guard fails the job when only one is set. `actions/create-github-app-token@v3` then mints the token `land-bot-pr` mints: this repository only, `contents` + `pull-requests` write, no `workflows`. The merge uses it and the digest comment keeps the default token. The step log names the identity it merged as, and a refused merge says whose it was. The key is safe here because the job checks nothing out and runs only `gh` and `npm view`. `dependabot-merge-self.yml` and the fourteen consumer callers pass the two secrets by name. New tests cover the four secret combinations, the two mint steps held equal, the key in the mint step alone, no repo code in the job, and the identity and refusal messages. Eight mutations, eight caught. Tests 293 → 298. Not run for real yet: no Dependabot PR was open in the family, and none can be raised from a session. The first one in a repo with the secrets is the test, on Dec 1 at the latest. |
| 2026-11-05 | FAM-1 (b): the App, end to end | **Netlify-kit's kit-pin bump landed itself as the family App.** It ran after #78 and Netlify-kit #62, which passes the secrets. Dispatched run 42062355165 went green in every job. `prepare` and `bump` succeeded, and `release` was skipped because a kit has no title. It opened Netlify-kit #63 as `jsvolos63-family-bot[bot]` and dispatched `Test` as `github-actions[bot]`, green at 16:15:43 UTC. The App merged #63 at 16:16:00 as verified commit 5839ddc. The App's push also fired the PR's `pull_request` run, green, with no approval wait. The merge fired `Test` (push) and `Release` on main. The other twelve callers were then wired to forward the two secrets when their repo holds them. BearsMockDraft also got a read/land job split for its refresh crons (#242). Netlify-kit was the only repo holding the secrets that day, so every other repo keeps the default token until the owner adds them. |
| 2026-11-05 | FAM-1 (b): the family App | **`land-bot-pr` opens and merges as the owner's GitHub App, `jsvolos63-family-bot`, wherever the repo holds its two secrets (0.22.4).** New inputs `app-id` / `app-private-key`. With both set, `actions/create-github-app-token@v3` mints a token for this repository alone with `contents` + `pull-requests` write and no `workflows`, and create-pull-request and the merge use it. The CI dispatch keeps the default token. With neither set, the default token and today's outcome. With one, the run fails before anything opens. New output `identity`. `kit-pin-bump.yml` declares the two secrets optional (`workflow_call.secrets`) and hands them to the `bump` job's land step only. Every caller passes them by name. A refused merge now says whose merge it was. New tests: the conditions for all four secret combinations, the token's exact permissions and scope, the key appearing in the mint step alone, the identity step's real script, the refusal messages, and the secrets placement in `kit-pin-bump.yml` (no job but `bump` names a secret, nothing before the land step runs repo code, no `secrets: inherit`). Each was mutation-checked: 7 mutations, 7 caught. Tests 286 → 293, lint clean. |
| 2026-11-05 | Liveness findings | **Bot merges are refused under the new branch protection, and signing did not fix it.** Every bot merge since protection went on (2026-11-02) failed with "the base branch policy prohibits the merge": Netlify-kit #58, BearsMockDraft #234 and #236. #73 added `sign-commits: true` on the theory that unsigned runner commits were the cause; the end-to-end test refuted it the same hour. Netlify-kit #59 and BearsMockDraft #236 were rebuilt signed, with both required checks green on the head from the dispatched run, and were still refused. A session PR as the owner with no review reads `clean`. Each bot PR also carries a `pull_request` run by `github-actions[bot]` that waits for approval and runs no jobs; the pre-protection bumps carried one too and merged. The refusing rule is not readable from a session; it is FAM-1 (b)'s open half (the row above). Signing stays: harmless, and it rules signatures out. A session merged #59, #234 and #236 on green CI. Until FAM-1 (b) lands, the 2026-12-02 bump in every repo, and the BearsMockDraft refresh crons, will end red with a green PR left open for a session or the owner to merge. |
| 2026-11-01 | Owner decisions | **Routine updates go from weekly to monthly, family-wide** (the owner's decision of 2026-11-01). The canonical texts now say so: `family/family-conventions.md`'s Dependencies section (npm and `github-actions` both monthly; the per-repo "monthly where the repo records why" exception is gone because monthly is now the rule; the 7-day cooldown stays; security updates are unscheduled and unaffected) and `family/maintenance.md`'s automation table (`kit-pin-bump.yml` monthly on the 2nd, ~06:41 UTC, news-kit ~06:11). Every caller's `kit-pin-bump.yml` cron moves to the 2nd at its current hour: GitHub cron ORs day-of-month with day-of-week, so "the first Monday" needs a guard job whose skipped runs would mask a failed bump from `family-liveness.mjs`; the owner chose a fixed date. `kit-pin-bump.yml`'s caller example and comments, this repo's `dependabot.yml` (npm weekly Tuesday → monthly) and CLAUDE.md follow. `family-liveness.yml` keeps its Monday run and gains `cron: '10 8 2 * *'`, so the monitor reads the bump the morning it runs instead of up to six days later. The weekly hygiene check in the protocol stays weekly: it watches the automation, it is not an update. Version 0.22.0 → 0.22.1 (`family/` changed). Also recorded: **FAM-1 (d) closed by owner decision** — auto-merge stays on for the news-kit and pwa-kit bumps (table above). Re-synced in every consumer in the same session. |
| 2026-10-07 | Same pass, a gap it caused to show | **`dependabot-merge.yml` reads "major" from the commit metadata too.** Surf-Tracker #291 was an ungrouped major (`@netlify/blobs` 8 → 11), rightly held. The robustness PR (#298) landed 11.1.1 by hand; Dependabot then rebased #291 into "Bump @netlify/blobs from 11.1.1 to 11.1.2" with its commit metadata still `update-type: version-update:semver-major`. The major check parsed only the title and body (11 → 11, not major), and the production rule took an ungrouped `direct:production` bump for a security update, so at 17:37 UTC it merged a production version update no session had read — a second 15-credit deploy minutes after the first. (Benign this time: deps-only, past the cooldown, CI green, and Surf-Tracker's health check read storage ok on the result.) The step now also counts a `semver-major` anywhere in the metadata, before the production question; that only ever adds holds. Replaying #291's real commit message: the old script merges, the new one holds. `test/dependabot-merge.test.mjs` gains the retargeted case (fails on the old script) and an `allow-major` control; 256 → 258 tests, lint clean. No version bump: `.github/` is outside version-guard-paths. Every consumer picks it up on its next Dependabot run (`@main`). |
| 2026-10-07 | Family robustness evaluation (all fourteen repos) | **`kit-pin-bump.yml`'s merge step is gated on `pull-request-number != ''`**, not on `pull-request-operation` being `created`/`updated`. A re-run or dispatch after a refused merge, with main and the kits unchanged, rebuilds a byte-identical branch; create-pull-request (the pinned v8.1.1) reports that as operation `none` while still naming the open PR, so the old gate skipped the merge and went green with the PR open — reproduced against the real pinned action bundle with a faked API, and the documented contract ("a blocked auto-merge of a validated bump fails the run") false on the family's own recovery path. BearsMockDraft found and fixed the same gate in its refresh crons (#209, its MAINTENANCE.md item (g) named this one). `test/workflows.test.mjs` pins the condition; it fails on the old line. 256 tests. **Dependabot #65** (`actions/download-artifact` 7 → 8) evaluated: v8 is ESM, unzips only zip content (`skip-decompress`, default off) and fails on a digest mismatch by default; the bump job downloads one zip artifact by `name` into `runner.temp`, which v8 still extracts straight to the path, and `upload-artifact@v7` is its newest major. Compatible; landed. Its first real exercise is a consumer's Monday bump in which a pin moves — read one such `bump` job log. No version bump: `.github/` is outside `version-guard-paths`. |
| 2026-10-01 | Family follow-ups (the 2026-09-30 loose-ends survey) | **0.22.0.** (1) **`dependabot-merge.yml` holds a grouped npm version update that bumps a direct production dependency** (`hold-production`, default true) — FAM-4's second half, which every app's audit row said needed a change here. Decided by Dependabot's commit metadata (`dependency-type: direct:production` beside a `dependency-group:`), so no caller config; an ungrouped production PR is a security update and still merges (John's News's own rule, and FAM-4's recommended shape); `indirect` and Actions bumps are not held; unreadable npm metadata is. New `test/dependabot-merge.test.mjs` runs the step's real script against a fake `gh` — 12 cases, every branch mutation-checked. (2) **family-liveness**: a dispatch of a scheduled workflow newer than its last scheduled run decides question 1 (the 09-28 report still named JFS-Sports' 09-21 kit-bump failure, fixed by a green dispatch on 09-22); pin lag is judged against the repo's own last bump run (`pinVerdict`), not "more than one commit behind" — which assumed every repo bumps weekly, would report market-monitor whenever two kit commits landed between its monthly runs, and on today's dispatched run (#6, 36842978266) reported Art-Gallery-'s news-kit pin two behind for commits that landed after its Monday bump; a healthy run closes #60. Today's run also showed the JFS-Sports finding gone and one real one left: market-monitor's smoke, red on an invalid `GEMINI_API_KEY` (owner). (3) **`kit-pin-bump.yml`**: a workflow-level `merge-sha` output (market-monitor #449's ask, so its `ci-on-main` can stop firing on months with no merge), a `maintenance-sync-command` step beside the CLAUDE.md one, and the "There is NO backstop" comment corrected. (4) **`tools/maintenance-doc-check.mjs`**'s CLI guard compared `argv[1]` plainly and so printed nothing and exited 0 through a symlink (market-monitor measured it 2026-09-30); both tools now compare real paths (`invokedAsScript`), with a symlink test that fails on the old guard. (5) **Canonical texts**: Service-worker updates now names one mechanism, the waiting worker (activate-on-install without claim is not swap-free — the SW spec's Activate step, measured in Chromium); Dependencies allows a recorded monthly cadence, requires the production/development group split and the 7-day cooldown, and states the production hold; the maintenance protocol's table, gap 1, questions 1/3/4, the weekly cadence and triage step 5 now carry the dispatch rule, the pin rule, the production hold and the `hold` label + `#<number>` record (the 0.21.9 rule that had reached no consumer). Re-synced here and in all thirteen consumers in the same session. (6) This repo's own dependabot.yml gained the cooldown and the production group (`esbuild`). Tests 255, lint clean, both sync checks and `tools/maintenance-doc-check.mjs` clean. **Not done here, recorded above:** FAM-1 (b)–(e), FAM-2, the seven apps' service-worker migrations; the owner-only branch cleanup. |
| 2026-09-26 | Hardening, from the family security audit (FAM-1) | **Split `kit-pin-bump.yml` into a read-only `prepare` job and a write-scoped `bump` job.** Until now one job ran `npm install` of kit commits resolved seconds ago, the kits' vendor CLIs and the caller's check-command with `contents: write` + `pull-requests: write` in its environment — in twelve repos every Monday, merged by nobody. Now every untrusted command runs under `contents: read`, the bumped tree crosses to the write job as a `git diff --binary` artifact applied with `git apply` (data, not code), the write job runs no repo code at all, and `prepare` refuses to hand over a patch touching `.github/workflows/`. New test in `test/workflows.test.mjs` pins which job runs the `inputs.*` commands, which holds write, the `needs` edge and the patch hand-over; both mutations (write token on `prepare`; check-command in `bump`) fail it. 17 → 18 workflow tests, lint clean. First execution, as always for this file, is a consumer's Monday run — dispatch one consumer's `kit-pin-bump.yml` by hand after this merges and read both jobs' logs. Not closed by this change, recorded in the audit: pins still resolve from HEAD with no provenance, and the PR still merges unreviewed; branch protection on the five public repos and a bot identity whose PRs trigger CI are next. Version 0.21.9 → 0.21.10 so the tag marks the behaviour change. |
| 2026-09-22 | Maintenance plan written | First plan for this repo; the family-wide half is now the synced block below and everything above it is what is true of the hub alone. Opted `test.yml` into `maintenance-check: true`, so both new gates run here against this repo's own tree. Verified green: 177 tests over 8 files, `eslint .` clean, `npm audit --omit=dev --audit-level=high` 0 vulnerabilities, `esbuild` pinned at the current release, every version `v0.17.0`–`v0.21.6` tagged, no stranded `auto/*` branch, `claude-md-sync --check` in sync. Seven things the writing turned up. (1) **The commit that added the maintenance protocol changed `index.mjs`, `bin/` and `family/` without bumping the version**, which `version-guard-paths` requires — the job had been skipped because it only runs on `pull_request`, so the push run was green and the PR would not be. Bumped to `0.21.7` in this commit; it is the only fix made here. (2) **`kit-pin-bump.yml` is the one reusable workflow with no local caller**, because this repo pins no kit — so every edit to it is first executed in twelve consumers on a Monday, which is how it stayed broken for five weeks. (3) **Four Dependabot majors are open and green, 13 days old, filling 4 of the `github-actions` ecosystem's 5 default PR slots**; one of them, `peter-evans/create-pull-request` 8.1.1, is the fix for the Node 20 runner deprecation that affects twelve repos. (4) **`family-liveness.mjs` reads only `?event=schedule`**, so the failure a canonical-text edit here causes — thirteen consumers red on push/PR CI — is invisible to the monitor written to watch this repo's blast radius. (5) **The esbuild 0.25.10 → 0.28.2 bump shipped with no version bump**, since `version-guard-paths` omits `package.json`; the same guard also omits `module-graph/` and `tools/`, both of which `files` ships, and `v0.21.5` was bumped by hand for a `module-graph` change the guard would not have demanded. (6) **No test in this repo reads any YAML** — four workflows serving fourteen repos are validated only by being run, one of them nowhere. (7) `README.md` still says the package "owns five jobs" and lists neither `jfs-sanitizer-policy-sync` nor `jfs-maintenance-sync`; `package.json`'s `description` omits the latter as well. Also confirmed by run 35681572086's step list that `github.repository == 'jsvolos63/vendor-cli'` matches this repo despite its canonical capital V, so family-ci's self-reference genuinely validates the PR's own tooling. |
| 2026-09-22/23 | Weekly sweep (interrupted by the account spend limit on the 22nd; finished on the 23rd) | Baseline at `main` `3e9e174`: 178 tests, `eslint .` clean. Final: 213 tests over 9 files, lint clean, both sync checks in sync, `tools/maintenance-doc-check.mjs` clean, `npm audit --omit=dev --audit-level=high` 0 vulnerabilities. **Weekly questions:** the monitor's first run (35789279594) exited 2 — `FAMILY_READ_TOKEN` does not exist — and opened #60, owner-only; this repo has no stranded `auto/*` branch (only the merged `claude/family-review-3urdej`) and pins no kit; its four bot PRs were the Dependabot majors below. **Landed on the branch, one commit each:** `peter-evans/create-pull-request` 8.1.1 (`5f6978f`, tag and `action.yml` inputs/outputs re-verified against the remote), `actions/checkout` v7, `actions/setup-node` v7, `actions/setup-python` v7 (#49–#52). **Fixed:** `test/workflows.test.mjs`, the first test here that reads YAML, mechanizing six of the invariant table's prose-only rows; `module-graph` added to `version-guard-paths`; `engines.node` `>=18` → `>=22`; the monitor reads `.nvmrc`; family-ci's version-bump job also runs on `workflow_dispatch` (the family merges on a green dispatch, which never carried it); `kit-pin-bump.yml` gains the `node-version-file` input family-ci has (inert unless passed); the monitor now reports a red default branch, red or conflicted bot PRs and workflows GitHub disabled for inactivity — reading PR verdicts from workflow runs, not check runs, so the documented token scope suffices, and asking per event so a 30-minute cron cannot push a red push run out of its window; README's job list and `package.json`'s description name all six bins. Version `0.21.7` → `0.21.8` (`tools/` changed). **Found in review:** the monitor read its own `family-liveness.yml` runs, and that run goes red on every finding and every could-not-check — so run 35789279594 (exit 2, before the token) would have made the first run WITH a token report the monitor itself as red on `main`, and each Monday after would report the previous Monday's red scheduled run: a latch no healthy family could clear. `judgedWorkflows` now drops that one path in this repo, with a unit test, an end-to-end test and a control. **Recorded, not done:** the monitor's `REPOS` roster is still prose-only against the real family; an `esbuild` bump still ships with no version bump because `package.json` is deliberately unguarded (guarding it would fail every Dependabot devDependency PR); `kit-pin-bump.yml` and `release.yml` can only be proven after merge — see "Deferred and stuck" for the four runs to watch. **Owner-only:** create `FAMILY_READ_TOKEN` (#60); turn on "Allow GitHub Actions to create and approve pull requests" in pwa-kit, fetch-kit and Netlify-kit; backfill the 15 untagged consumer versions by dispatching `release.yml` at each commit. |
| 2026-09-24 | Monitor fix, from its first full run | The first two runs with `FAMILY_READ_TOKEN` (35914155538 attempt 2 and 35918562939, 2026-09-23 20:19 and 20:49 UTC, 15:19 and 15:49 CDT) exited 1 with 44 findings each; two were Surf-Tracker #256 — stale and red — a Dependabot major that repo's MAINTENANCE.md holds on purpose (its gate test fails on 9.0.1, by design), beside #273, held the same way. A PR held by decision was indistinguishable from one nobody had looked at, so the run could never go green. **Fixed (0.21.9):** an open bot PR carrying the label `hold` is listed under "Held (recorded in MAINTENANCE.md)", and in a new per-repo column, instead of as stale or red/conflicted — only when its repo's `MAINTENANCE.md`, read on the default branch through the contents scope the token already has, names it as `#<number>` outside the synced block. A label with no record is a finding ("held without a recorded reason") and the PR is judged as unlabelled; a missing or unreadable file is could-not-check and mutes nothing; a person's PR is untouched; a family whose only open business is recorded holds exits 0. The file is read once per repo and only where a bot PR carries the label. The monitor now imports `splitDoc` from `tools/maintenance-doc-check.mjs`, and a new test holds its import graph to `node:` builtins and files under `tools/`. **Proof:** 14 new tests in the first pass (unit, and the end-to-end stub, which now logs every request it serves, so "once, only where needed" is asserted); 21 mutations — the label alone muting, the label ignored, 404 or 403 read as an empty record, an unread record counted as recorded, a person's PR honoured, the file read in every repo, the digit and repo-prefix guards on `#<number>`, the synced block not stripped, the Held section, column or JSON list dropped, the unbacked-label finding dropped, a held PR still judged, a case-sensitive label, an npm import in the sibling tool, the read off the default branch, the stale threshold moved, a person's PR judged, health skipped for held PRs — each fails a test. **Found in review:** triage needs every bot PR's verdict before it can decide anything, so the verdict reads moved ahead of the stale findings — and one PR's verdict failing to read (a 5xx on `pulls/<n>`) then threw the whole repo into could-not-check with its stale findings, the other PRs' verdicts, its holds and its pin checks dropped, where before only that PR's red/conflicted half was lost. A failed verdict read is now recorded against that PR (`bot PR #<n>: …`, still exit 2) and the rest of the repo is judged; a 15th test drives it end to end and fails on the pre-review head. Diagnosis step 8 also said a held PR stays "in sight": it does only in the job summary, and in the issue in a week with something else to report, since a held PR alone comments on nothing — reworded. Baseline 213 → 228 tests, lint clean, both sync checks and `tools/maintenance-doc-check.mjs` clean. **Not done here:** labelling Surf-Tracker #256 and #273 (a consumer session's call, and labels are out of this session's remit); until they carry `hold` the monitor still reports them, correctly. `family/maintenance.md`'s weekly question 4 still reads "Is any bot PR older than seven days, red, or conflicted?" with no mention of holds; it is untouched here because editing the canonical text forces a same-session re-sync of every consumer. |

<!-- maintenance-check:allow
npm run check                 # named to record that this repo has NO aggregate check script, unlike two family repos
npm run vendor:check          # named to record its ABSENCE here; family-ci's vendor-script-parity step reports "scripts absent - skipped"
npm run vendor:sync           # same: this repo vendors nothing, so neither script exists
npm run version:stamp         # this repo SHIPS jfs-version-stamp and runs it on nothing; there is no versionStamp block
npm run version:check         # same: the version is guarded by family-ci's version-bump job, not by a local script
npm run kit-pins:bump         # named to record that this repo pins no @jfs kit and so has no bumper script
npm run policy:check          # news-kit's script, named as the kit-side gate on the canonical sanitizer policy; not a script here
.github/workflows/ci.yml      # the filename consumers use for the workflow that calls family-ci; this repo's is test.yml
.github/workflows/smoke.yml   # market-monitor's production smoke check, named as the family's only failure-opens-an-issue precedent
.github/workflows/health.yml  # Surf-Tracker's daily health check, named for the same reason
-->

<!-- jfs-family-maintenance:start — managed by jfs-maintenance-sync; edit family/maintenance.md in @jfs/vendor-cli -->

## Family maintenance protocol

This section is identical across every repo in the @jfs family. It is managed
by `jfs-maintenance-sync` (@jfs/vendor-cli) and checked by family CI — edit
`family/maintenance.md` in the vendor-cli repo, not here.

It covers what is true of **every** repo. What is true of THIS one — its
automation inventory, its upstreams, its invariants, its diagnosis ladder — is
the repo-specific half of this file, above.

### What the automation does, and what it deliberately leaves

Four reusable workflows in `@jfs/vendor-cli` carry the whole family's upkeep.
A repo calls the ones that apply to it:

| Workflow | Fires | Lands by itself | Leaves for a session |
| --- | --- | --- | --- |
| `family-ci.yml` | every push, every PR, `workflow_dispatch` | — it *is* the gate | nothing |
| `dependabot-merge.yml` | when CI completes on a Dependabot PR | every bump that is minor or patch, squash-merged on green — except a grouped version update of a direct production dependency (a security update, which arrives ungrouped, still lands) | **every major**, **every grouped npm version update bumping a direct production dependency**, and any PR it can't parse |
| `kit-pin-bump.yml` | monthly, on the 2nd ~06:41 UTC (news-kit ~06:11, ahead of its consumers) | the `@jfs/*` pins, the re-vendor, the CLAUDE.md and MAINTENANCE.md family blocks, the version bump where the caller's command makes one | nothing, when it works |
| `release.yml` | CI green on `main` | the `v<version>` tag and its GitHub release | nothing |

Every automation that opens a PR and merges it itself (the kit-pin bump, and
BearsMockDraft's data crons) does it through one shared action,
`.github/actions/land-bot-pr`: a signed commit, the repo's CI dispatched on
the PR's branch, and a merge pinned to the commit that CI passed. One copy, so
a fix to that path lands everywhere at once.

Three gaps follow from that table and they are the whole reason this protocol
exists. They are not oversights; each is a deliberate refusal to automate a
judgement call, and each therefore needs a cadence instead.

**1. Majors and production bumps accumulate, and the backlog is not
inert.** A major is a judgement, not a merge, so `dependabot-merge.yml` leaves
it open. So is a minor or patch version update of a direct production
dependency: it deploys into the runtime that holds the keys, and the suites
fake the network, so green CI says nothing about what the release does — a
session reads it first. (A security update is not held: it arrives outside
the groups, and a published fix should not wait.) Nothing schedules the session that makes the judgement, and
`.github/dependabot.yml` caps open PRs. Once the cap is full of unreviewed
PRs, the development minor/patch PR — the one the automation *does* land —
stops being opened at all. The backlog turns from a to-do list into a block on
the working half of the pipeline.

**2. CI cannot check prose, or anything whose halves live in different
files.** Every repo's gate parses what it ships, lints it, regenerates the
vendored copies, checks the version stamp and runs the suite. None of that
notices that CLAUDE.md describes a module that moved, or that a value added to
one file has no matching entry in the two others that must agree with it. The
family's answer is the same every time and it is worth repeating: **an
invariant whose halves live in different files belongs in a test, not a
comment.** Prose does not hold. Where a cross-file rule is still only written
down, the monthly sweep is what checks it, and mechanizing it is the standing
work.

**3. Nothing watches the upstreams.** Every feed, API, scraped page and
published dataset belongs to somebody else, and these apps fail soft by
design: an upstream that 404s, moves, rate-limits the deploy's egress IP or
starts answering with a bot wall yields less content, one line in a
diagnostics payload, and a green CI run. The only way to notice is to look.

And one standing limitation that applies to every repo here: **the suites fake
the network.** That is what makes them fast, offline and safe to run
air-gapped, and it is exactly why a breaking change in a client library or an
upstream's payload shape ships green. A green suite is evidence about this
repo's code. It is never evidence about its dependencies' behaviour, and never
evidence that the deploy works.

### Who watches the watchers

The automation above is what makes fifteen repos maintainable with the owner
away, which makes a silent failure *in the automation* the highest-severity
failure mode in the family — and until this protocol existed, nothing watched
it at all.

The failure is not hypothetical and it is not rare. A `workflow_run` that
fails on a schedule produces no issue, no comment and no message anyone reads;
it leaves a red mark on a page nobody opens. Measured on 2026-09-22: the
weekly kit-pin bump had failed on **every** scheduled run for four to five
weeks in four repos, from two unrelated causes, with no signal of any kind.
Three of them had pushed a correct bump to an `auto/kit-pin-bump` branch that
no pull request was ever opened for. One patch release of the vendoring
generator had gone unvendored family-wide as a result — the same class of
failure the vendor-cli notes already record happening once before, fixed at
the source, and recurred by a different mechanism.

So the weekly check below is not optional hygiene. It is the one cadence that
protects every other cadence, and it asks four questions:

1. **Did each scheduled workflow's last run succeed?** Not "is `main` green" —
   a scheduled run fails on its own page. Check the run, not the branch. A
   dispatch of the same workflow on the default branch since then is the
   same automation run by hand, and counts.
2. **Is there a stranded `auto/*` branch?** A branch with commits and no open
   PR means the automation did its work and could not deliver it. On any repo:
   `git ls-remote --heads origin 'refs/heads/auto/*'` against the open PR list.
3. **Are the `@jfs/*` pins actually current?** A pin that lacks a kit commit
   older than the repo's own last bump run is a bump that is not landing,
   whatever the workflow page says. A commit newer than that run is the
   cadence — the family bumps monthly, so a repo lags its kits for up to a
   month by design. Compare against the run, not against hope.
4. **Is any bot PR older than seven days, red, or conflicted — and is any PR,
   bot or person, green and mergeable for over a day and still open?** The
   second half is finished work nobody landed: a session that ended before its
   merge, or a bot PR whose own merge was refused. Merge it, or hold it on the
   record as below. A production
   dependency's minor/patch PR that `dependabot-merge.yml` left open is the
   week's work, not a hold: read each package's release notes and what changed
   between the versions, then squash-merge it once CI is green. A bot PR held
   on PURPOSE — a major the triage below said to hold — carries the label
   `hold` AND is named as `#<number>` in this file's repo-specific half, with
   the reason and the condition that would lift it; the family monitor lists
   such a PR as held instead of reporting it. A `hold` label the file does not
   record is itself a finding, and mutes nothing.

A clean week needs no action. Say so and stop.

### The cadences

#### Every change — before the push

These are the existing rules, restated so the protocol is complete in one
place:

- Run the repo's own gate command — the same steps CI runs, so the two cannot
  drift. Push only once it is clean.
- Bump the version and run the stamper whenever a **shipped asset** changes.
  Every app here serves its shell from a versioned service-worker cache, so a
  missed bump leaves returning visitors on the stale build — the exact failure
  the family flow exists to prevent. A change that never reaches the browser
  needs no bump.
- Never hand-edit generated output: a vendored kit copy, a stamped constant, a
  baked dataset. Bump the pin and re-run the generator; the copies are
  reviewed as bundler output, not as source.
- A new external resource changes the CSP, in **every** file that declares one.
- Docs change in the commit that makes them wrong, not in a later sweep.
- Open the PR ready for review, dispatch CI, and merge on green — a
  session-pushed branch fires no `pull_request` workflows, so a dispatched run
  on the head commit is the only gate there is. A PR left open and green is a
  loose end; the family monitor reports it after a day.
- A fix to a scheduled job is verified by dispatching that job in the same
  session, as a dry run where the workflow has one, and watching it finish.
  Never leave it for the next scheduled run: Art-Gallery-'s Wikidata bake fix
  of 2026-11-02 was left for the next bake, due 1 January, and the dry run that
  proved it took minutes.
- A change to a setting the automation depends on (branch protection, an
  Actions permission, a secret, a token's scope) is verified the same way:
  dispatch one run of each automation it touches and watch it land. Branch
  protection went on in every repo on 2026-11-02 and no bot run was tried
  afterwards; three automations stopped landing their work, and the first
  refusal was merged by hand without being written down. A kit's kit-pin bump
  is the cheapest probe, since a kit deploys nothing.

#### Weekly — pipeline hygiene (~10 minutes)

The four questions under "Who watches the watchers" — question 4 includes
merging, after reading, the production bumps the merge workflow left open.
Nothing else.

#### Monthly — the sweep (~1 hour)

Work the sections in this order, because each one's output feeds the next:

1. **Cross-file drift** — fix first. A failure means two files that must agree
   no longer do, and where the check is gated, CI is already red.
2. **Dependency currency** — every outstanding major goes through the triage
   below. Record the verdict; do not re-derive last month's no.
3. **Advisories** — a high or critical in a *shipped* dependency already has
   CI red where the prod-audit gate is on. When no version bump resolves it —
   an upstream pinning a vulnerable transitive exactly — an `overrides` entry
   is the family's escape hatch.
4. **Upstreams** — probe the ones this repo owns a probe for, and read the
   result against its documented caveats. A datacenter IP gets a correct 403
   from Cloudflare-fronted hosts; the probe reports it and cannot tell you
   which it is.
5. **Delivery** — confirm the version being served is the one that shipped.
   See "Green CI is not delivered".
6. Add a row to the run log at the bottom of this file.

#### Quarterly, or whenever a signal says so

- **Runtime floor.** `engines.node` (or the language equivalent) against what
  upstream still supports and against the floors the outstanding majors
  demand. This is the single decision that most often unblocks a stuck major
  backlog, and it is a runtime decision before it is a dependency one.
- **Platform.** The function runtime, the bundler, the header set, the actions
  pinned by SHA — a pinned third-party action ages into a deprecated runner.
- **Security re-read.** The SSRF guards, the rate limits, the origin gates,
  what the public diagnostics endpoint discloses, and whether every key is
  still scoped, spend-limited and rotatable.
- **Upstream inventory.** Not "does it answer" but "is it still the right
  source" — a feed that died, a sanctioned route that now exists where a proxy
  was used, a pinned figure that has rotted.

### Major-bump triage

"Does CI pass?" is the wrong question for a major, because the suite fakes the
network. Work these in order and stop at the first step that says hold.

**1. Inventory the call sites.** Grep the import; read every use. Most majors
turn out not to touch the API this repo actually calls. Write down what you
depend on before reading a single release note.

**2. Check the engine floor** against the runtimes that really execute the
code — not only the declared floor, but the function runtime, the build image
and whatever the local entry point runs. A major that raises the floor is a
runtime decision first. Decide the floor, then come back.

**3. Prove it, at the bar the dependency's class demands.**

| Class | What counts as proof |
| --- | --- |
| Pure JS the suite really exercises | the repo's gate command |
| Native module | a scratch script reproducing this repo's *exact* usage against the new version — and whether it installed a prebuilt binary or compiled from source, which changes CI time and can fail on the build image |
| A client the suite **fakes** | nothing the suite can say. Diff the real export surface between the versions and read the call sites by hand |
| Browser-shipped | whatever gate executes the real module graph — a link error is invisible to a linter and arrives as `undefined` under a bundler-transformed test runner |

**4. Land it.** One major per PR unless they are genuinely independent and all
trivially verified. Bump the version only if a shipped asset changed — a
dependency bump that touches nothing shipped must not churn the
service-worker cache name.

**5. Or hold it — visibly.** A major that should not land gets a row in this
file's deferred table, with the reason and **the condition that would change
the answer**, naming the PR as `#<number>` — and the PR gets the label `hold`.
The bot keeps the PR open either way; the table is what stops the next session
spending an hour re-deriving the same no, and the label plus the number is
what lets the family monitor tell a decision from a forgotten PR.

### Green CI is not delivered

CI going green means the code is sound. It does not mean anyone received it.
The deploy is a second gate, it runs after CI, and it can fail on its own —
and when it does, nothing breaks and nothing says so: the platform keeps
serving the last good build, the stamped version never moves, no update pill
ever appears, and the change is simply absent for everyone. That is the same
shape as a stale dataset — every automated check green, the product quietly
not doing the new thing.

So after a merge, confirm that the build being served is the one that shipped:
compare the version in the repo against the version the live site reports and
against the one its service worker carries. Three agreeing numbers is delivery
confirmed. The last two lagging the first means the deploy failed or has not
finished.

### What a maintenance session must not do

- **Do not "clean up" a load-bearing irregularity.** Every repo here carries
  measured numbers, deliberate fallback orderings and odd-looking guards that
  encode a bug already paid for. Each repo lists its own above; the rule is
  that an oddity with a comment recording a measurement is evidence, not
  cruft. Simplify the interior freely. Before simplifying anything that
  touches a boundary, make sure that boundary's checks exist and pass.
- **Do not weaken a gate to make it pass.** A skipped test, a loosened
  assertion and a silenced linter rule all read as green. If a check is wrong,
  fix or delete it deliberately and say why; if it is right, fix the code.
- **Do not let a check pass quietly when it could not run.** "Could not check"
  must never be reportable as "fine" — the one failure mode that makes a
  monitor worse than no monitor. Keep the exit codes distinct.
- **Do not extract a kit to solve a duplication.** The bar is a third
  consumer *and* drift that has already caused a real bug or a manual
  reconciliation. Prefer growing an existing kit.

### The run log

Every sweep ends with a row in the repo-specific run log: the date, the
cadence, and what was actually found and done — including "clean". A sweep
that leaves no trace is a sweep the next session will repeat from scratch, and
the log is the only record of why a held major is still held.

<!-- jfs-family-maintenance:end -->
