# @jfs/vendor-cli — working notes for Claude

Shared dev CLI for the `@jfs` kit family — the vendoring generator
(esm/global/cjs, surface derived from the kit's own exports) plus the
consolidated kit-pin bumper (`jfs-bump-kit-pins`), kit-pin existence
pre-flight, version stamper (`jfs-version-stamp`), and the two canonical-text
synchronizers (`jfs-claude-md-sync` for CLAUDE.md's family conventions,
`jfs-maintenance-sync` for MAINTENANCE.md's family maintenance protocol) the
consumers used to each hand-roll. It also hosts the family's own monitoring —
see "Who watches the watchers" below. Every consuming repo's `vendor:sync` /
`vendor:check` / `version:stamp` script runs a bin from here, so a breaking
change lands in every app's CI as the monthly bump moves its pin.

## Family CI (`.github/workflows/family-ci.yml`)

This repo also hosts the family's reusable CI workflow. Every repo's CI
calls it (`uses: jsvolos63/vendor-cli/.github/workflows/family-ci.yml@<sha>
# vX.Y.Z` — a release's commit, never `@main`; see below) instead of
hand-copying the checkout/node/install/check skeleton; it carries the
kit-pin pre-flight (the same `jfs-check-kit-pins` bin consumers can run
locally — not a second spelling of it), the CLAUDE.md family-conventions
check, the shipped-dependency audit gate (`prod-audit` — `npm audit
--omit=dev --audit-level=high`), the whole-tree audit and the registry
signature check (`audit`, `audit-signatures` — the two JFS-Sports ran in its
own check list, since `prod-audit` covers nothing in a repo whose every
dependency is a devDependency; both opt-in), the kit-style version-bump
guard (`version-guard-paths`), `maintenance-check`, `claude-md-check`,
`python-version`, and `node-version-file` (point it at a repo's `.nvmrc` so
one file governs CI and the deploy, instead of the version being named once
here and once for the deploy where the two can drift) as inputs; its
`install-command` default is `npm ci --ignore-scripts`, so no package's
install script runs in CI unless a caller asks for it by name. Edits to it
land in every pinned consumer's CI when that consumer's pin rolls — treat
them like kit API changes. This repo's own `test.yml` references it locally
(`uses: ./…`) so a PR editing the workflow validates against its own copy.

**The tooling it checks out is at the commit it was called at (2026-11-13,
FAM-2).** The kit-pin pre-flight, the CLAUDE.md and the MAINTENANCE.md gates
run from a checkout of this repo into `.jfs-family/vendor-cli`, and that
checkout took no `ref` — it fetched main. So pinning a caller's `uses:` to a
release would have pinned the YAML and not the code: an old workflow running
whatever tooling main held that day, a mismatch that breaks without warning
when the two move together (JFS-Sports measured it on run 43338472557, and
that is why no caller could be pinned before this landed). The commit comes
from **`job.workflow_sha`** — GitHub's own record of the commit it fetched
the called workflow from. Measured on FlightCheck run 43414050010 before the
mechanism was chosen: in a reusable workflow the `job` context carries
`workflow_repository`, `workflow_file_path`, `workflow_ref` and
`workflow_sha` for the CALLED workflow (`job.workflow_sha` = the commit the
caller's `uses:` resolved to), while `github.workflow_ref` /
`github.workflow_sha` are the CALLER's, `github.job_workflow_sha` does not
exist, and the run API's `referenced_workflows` — the other record of the
same fact — is refused under `contents: read`. The `tooling` step hands the
whole `job` context in as JSON (six fields, no secret), reads the commit
with jq, logs the record, checks this repo out there and then PROVES it
(`git rev-parse HEAD` in the log, held equal to the commit); a caller still
at `@main` gets the commit main resolved to for its run — the same code as
its YAML, which is the point — and a `::warning::` naming FAM-2. The same
script, byte for byte, sits in `kit-pin-bump.yml`'s write job, which checks
this repo out the same way and calls `land-bot-pr` from that checkout
(`uses: ./.jfs-family/vendor-cli/.github/actions/land-bot-pr`) — it used to
call the action `@main`, so even a pinned caller handed its write token and
the App key to main's code. `test/workflows.test.mjs` holds the two copies
identical, runs the script against a pinned call, a branch, a tag and a
context with the field missing, and fails any vendor-cli checkout with no
`ref`. (The first draft read the ref off the caller's own `uses:` line with
grep and sed; the measurement made that parsing unnecessary.)

Two things follow for the canonical texts. The CLAUDE.md and MAINTENANCE.md
gates now compare against the PINNED commit, not main, so an edit to a
canonical text reaches a consumer when its `uses:` pin rolls — Dependabot's
monthly `github-actions` entry, behind the 7-day cooldown — and the rolling
PR itself goes red until that consumer's block is re-synced (the kit-pin
bump re-syncs from the npm pin, on its own date). A session that edits a
canonical text still re-syncs every consumer in the same session; the pins
mean the blast is no longer instant, not that it is gone.

## Kit pin bump (`.github/workflows/kit-pin-bump.yml`)

The second reusable workflow: the pin-bump/re-vendor/auto-merge flow that
eight consumers used to hand-copy (~104 lines each, all eight drifted).
Monthly in every caller, on the 2nd at ~06:41 UTC (news-kit ~06:11, ahead of
its consumers) — the owner's decision of 2026-11-01; until then it was weekly
on Mondays everywhere but market-monitor.
Callers keep only the schedule and their repo-specific commands; everything
else — checkout, node, install, `jfs-bump-kit-pins`, PR open, squash-merge —
lives here. Inputs: `check-command` (required — the repo's CI checks, run
in-workflow because default-token PRs never trigger pull_request CI),
`install-command` (default `npm ci`), `vendor-sync-command`,
`claude-md-sync-command`, `maintenance-sync-command` and
`version-bump-command` ('' skips any), `node-version` (default 22),
`node-version-file` ('' keeps `node-version`; the same opt-in family-ci has),
`auto-merge` (default true), `soft-fail` (default false), `release-title`
('' skips), `pr-body-extra`, `ci-workflow` ('' finds the one workflow that
calls family-ci.yml and has `workflow_dispatch`) and `ci-wait-minutes`
(default 40). One output: `merge-sha`, the squash commit the
bump landed, empty when nothing merged — a caller that dispatches its own CI
on main afterwards gates on it (market-monitor's `ci-on-main` asked for it;
before it, that job fired on every run, merged or not).

**The bump is two jobs, and the split is a security boundary** (2026-09-26,
audit finding FAM-1). Everything that executes code nobody reviewed — the
`npm install` of kit commits resolved seconds ago and their lifecycle
scripts, the kits' own vendor CLIs in `vendor-sync-command`, and the
caller's `check-command`, which imports the freshly vendored copies — runs
in `prepare`, whose token is downgraded to `contents: read`. It hands the
bumped tree to `bump` as a git patch artifact, and `bump` — the only job
with `contents: write` + `pull-requests: write` — executes nothing from
the repo: checkout, `git apply`, open the PR, merge. A compromised kit
commit landing in the monthly bump can therefore at worst ship itself in
the PR it was always going to ride; it cannot push to the default branch,
touch other branches or approve anything. A patch that touches `.github/` or
`.claude/` is refused twice: early in `prepare`, and again in `bump` after
`git apply`, the copy the untrusted code cannot reach. `test/workflows.test.mjs`
holds the split (which job runs the `inputs.*` commands, which holds the
write token, that the write job depends on the read job and applies a
patch rather than checking out a pushed branch), each half shown to fail
on a mutated copy. Before the split, one job ran the untrusted commands
with the write token in its environment. What the split does NOT close:
the pins are still resolved from each kit's default-branch HEAD with no
provenance check, and the PR still merges unreviewed — branch protection
on the five public repos (a settings change) and a bot identity whose PRs
trigger CI are the next two steps, recorded in the family audit.

The `claude-md-sync-command` step (default: `npm install` then
`npx --no-install jfs-claude-md-sync`) is how the canonical
family-conventions text propagates: an edit to
`family/family-conventions.md` is a vendor-cli commit, so it reaches every
consumer as a vendor-cli pin bump, and the bump PR now carries the
re-synced CLAUDE.md block with it. Before this step the sync was manual
and nothing ran it — when the canonical text gained the Look & feel
section, six consumers sat red on family CI's conventions check until a
session re-synced them by hand. The re-install in the default matters:
syncing from a stale pinned copy could regress the block, which is worse
than skipping. `maintenance-sync-command` does the same for the
MAINTENANCE.md family-maintenance block (default: `jfs-maintenance-sync` when
the repo has a MAINTENANCE.md — the bin refuses to create one); until
2026-10-01 only CLAUDE.md rode the bump, so an edit to `family/maintenance.md`
left every opted-in consumer red with nothing to carry the fix. Both are a
BACKSTOP, not the delivery — see "The canonical family-conventions text"
below for why the sync cannot wait for the monthly bump.

**The bump tags the version it lands, because nothing else can.** The merge
this workflow makes is a default-`GITHUB_TOKEN` merge, and a `GITHUB_TOKEN`
push fires no workflows — the same fact that forces the check step to run the
repo's CI itself, one layer up. So the merged commit gets no CI run on main,
no `workflow_run` reaches the repo's Release workflow, and `release.yml`,
gated on exactly that run, never fires. Measured on 2026-09-22: **fifteen
versions had landed on main untagged**, every one of them a Monday pin bump —
Weather 6, Art-Gallery- 3, John's News 2, market-monitor 2, Surf-Tracker 2.
A second `gh release create` here would have been a second set of rules about
what may be tagged, so the `release` job CALLS `release.yml` instead (nested
`workflow_call`), handing it the squash commit `gh pr merge` just made. Three
things hold it together: the caller opts in with `release-title` (a repo with
no Release workflow must not be tagged out of a `package.json` that does not
name its app version — BearsMockDraft's carries no `version` field at all, its
app version being `js/version.js`); the sha comes from
`gh pr view --json mergeCommit`, not from "the head of main now", which would
race whatever merged next; and `release.yml` still refuses a version whose tag
exists, so a kit caller — which bumps no version — simply no-ops. With
`auto-merge: false` nothing is skipped that matters: a human's merge fires CI
and the ordinary gated path tags it.

**A bump merges itself only where the repo holds the family App's two
secrets.** Protection went on every family `main` on 2026-11-02, requiring the
two `family-ci` checks with admins exempt, and every merge the default token
has made since was refused with "the base branch policy prohibits the merge".
That includes Netlify-kit #59 on 2026-11-05, with a signed commit and both
required checks green on its head from the dispatched run. A PR opened by a
session as the owner, with no review, reads `clean` in the same repos. The
rule that refuses the merge is not readable from a session. So since 0.22.4
the bump opens and merges its PR as the owner's GitHub App,
`jsvolos63-family-bot`, installed on every family repo. FAM-1 (b)'s bot
identity is that App. It was proven end to end the same day: Netlify-kit #63
was opened and merged by `jsvolos63-family-bot[bot]` on green dispatched CI. The two secrets, `FAMILY_BOT_APP_ID` and
`FAMILY_BOT_PRIVATE_KEY`, live in each repo's `family-bot` ENVIRONMENT, whose
deployment branch rule admits only the default branch (since 2026-11-05).
As repository secrets they were readable by a workflow pushed to any branch,
and the key mints write tokens for every family repo. A caller passes both
by name (never `secrets: inherit`), the workflow declares both optional,
and only the `bump` job reads them; it names the environment, so the
environment's values win over any repository secret of the same name.
`test/workflows.test.mjs` holds that exactly the two key-holding jobs here
name it, and `prepare` never does. `land-bot-pr`
mints an installation token for that one repository with `contents` and
`pull-requests` write and nothing else. With no `workflows` permission, a
`.github/workflows/` change stays unpushable, as it is under the default
token. A repo without the secrets keeps the default token, and a session or
the owner merges its green bump PR. A repo with only one of the two fails the
run before anything is opened. The CI dispatch always uses the default token.
An App-opened PR's merge fires CI on main, and its push also fires
`pull_request` CI on the same head commit. That run's check runs carry the same
names as the dispatched run's, so branch protection reads the required checks
as pending until it finishes too. So under the App the merge waits for every
run of the CI workflow on the head, while the dispatched run's result still
decides whether to merge at all. Weather #178 is why: its merge came seconds
after the dispatched run went green and seconds before the `pull_request` run
did, and it was refused with the same "base branch policy" message.
**The private key goes only to a
job that has run nothing from the repository**: it can mint a token for every
repo the App is installed on, and a step earlier in the same job can rewrite
the action on the runner's disk. `test/workflows.test.mjs` holds that for the
bump, and BearsMockDraft's refresh crons were split into a read job and a land
job for the same reason. The PR step still passes `sign-commits: true`, so a
signature rule is never the blocker. GitHub signs as the token's bot.

**The bump PR is merged only on a green CI run of its own head commit**
(since 2026-11-02). Every family `main` is branch-protected and requires the
family-ci checks, and a PR opened with the default `GITHUB_TOKEN` fires no
`pull_request` workflow, so a bump PR used to carry no check runs and its
merge was refused (the first run to meet it would have been 2026-12-02's).
`workflow_dispatch` is the one event that token may still fire: the `ci` step
dispatches the caller's CI workflow on `auto/kit-pin-bump`, polls the runs of
that workflow for the PR's head SHA (`event=workflow_dispatch`, created after
the dispatch), and the merge runs `gh pr merge --match-head-commit` on that
SHA only when the run concluded `success` — the run whose `family-ci / …`
check runs branch protection reads. A red, cancelled or unfinished run reds
the job and leaves the PR open (`soft-fail` makes it a warning, still
unmerged); with `auto-merge: false` it only dispatches, so a human finds the
checks there. The step runs nothing from the repo: it reads the PR and the
workflow files and calls the Actions API, and the CI it starts runs under the
CI workflow's own token. It needs `actions: write`, so **every caller grants
it** — a caller without it fails at startup, because a called workflow cannot
ask for more than its caller gave. The in-workflow `check-command` run stays:
it is what decides whether a PR is opened at all.

**Those steps live in one shared action, `.github/actions/land-bot-pr`**
(since 2026-11-05). Opening the PR with a signed commit, dispatching CI and
merging pinned to the head is a composite action that the bump's write job
calls from its checkout of this repo at the workflow's own commit
(`uses: ./.jfs-family/vendor-cli/.github/actions/land-bot-pr`, since
2026-11-13; it was `@main`), and BearsMockDraft's two refresh crons call
pinned to a release (`…/land-bot-pr@<sha> # vX.Y.Z`). Each used to carry its own copy, and the
copies drifted: the CI gate landed in the bump on 2026-11-02 and not in the
crons, so the crons stopped landing data the next morning. A composite and
not a reusable workflow, because the steps need the job's working tree: a
second job would have to hand the tree over as an artifact, as the
prepare/bump split does. It runs nothing from the calling repo, so it is safe
in a write-scoped job. Its inputs are the branch, the commit message, title
and body, `add-paths`, `ci-workflow`, `ci-wait-minutes`, `auto-merge`,
`soft-fail`, `stuck-note` (what goes stale while a refused PR sits open) and
the App's `app-id` / `app-private-key`; its outputs include `merged`,
`merge-sha` and `identity` (`app` or `default`), which a caller reads instead
of a step outcome. `test/land-bot-pr.test.mjs` runs its CI and merge scripts
against a fake `gh`, and `test/workflows.test.mjs` holds every call to its
declared inputs and its own third-party pins to the pinning policy.

The important behavior change vs. the old copies: a blocked auto-merge of a
validated bump **fails the run** instead of emitting an invisible
`::warning::` (the old failure mode is how pins silently drifted across the
family); `soft-fail: true` restores warning-only. A minimal caller:

```yaml
name: Kit pin bump
on:
  schedule:
    - cron: '41 6 2 * *'
  workflow_dispatch:
permissions: {}            # nothing by default; the job asks for its own
jobs:
  bump:
    permissions:
      contents: write        # the caller must grant all three — a called
      pull-requests: write   # workflow can't elevate its token
      actions: write         # dispatch the repo's CI on the bump branch
    # A release's commit, never @main (FAM-2); Dependabot rolls the pin.
    uses: jsvolos63/vendor-cli/.github/workflows/kit-pin-bump.yml@<sha> # vX.Y.Z
    secrets:                    # the family App's two, by name; empty keeps
      FAMILY_BOT_APP_ID: ${{ secrets.FAMILY_BOT_APP_ID }}          # the
      FAMILY_BOT_PRIVATE_KEY: ${{ secrets.FAMILY_BOT_PRIVATE_KEY }} # default token
    with:
      check-command: |
        npm run check
        npm test
```

A **kit** caller (no `vendor:sync`, no `version:stamp` — its semver tracks
`index.js` + `bin`) must also pass `vendor-sync-command: npm install
--ignore-scripts` (so `package-lock.json` follows the bumped pin) and
`version-bump-command: ''`.
Left at the defaults the run dies on `Missing script: "vendor:sync"`, which
pwa-kit, netlify-kit and fetch-kit did on every scheduled run for two weeks
while nothing watched: their vendor-cli pins sat at 0.18.1 against 0.21.3,
and because each kit's vendor shim resolves the CLI from INSIDE the kit,
every consumer vendored those three kits through the stale generator.

**The bump's `release` job is the one self-reference that is a SHA pin.** A
nested reusable-workflow call can be neither a local path (`./` there names
the CALLER's repository) nor an expression, so it cannot follow the tooling
checkout the way `land-bot-pr` does; it is `uses:
jsvolos63/vendor-cli/.github/workflows/release.yml@<sha> # vX.Y.Z`, a release
of this repo, and Dependabot's `github-actions` entry rolls it like any other
pin. A change to `release.yml` therefore reaches the bump's tagging one
release later — the pin lags on purpose, and `test/workflows.test.mjs` holds
it as the only `jsvolos63/vendor-cli/…@` reference in this repo's workflows.
Since 0.24.1 the same suite asks GitHub for the commit the pin names: it must
exist, be what the version in the comment tags, and carry a `release.yml` that
declares every input and secret the call passes and requires none it omits. A
wrong pin used to pass, and would have stopped every caller's monthly bump. It
is the one test here that needs the network, and it fails when it cannot ask,
in different words from "no such commit".

Since 2026-11-13 every install the bump runs is `--ignore-scripts` by default
(`install-command`, and the re-installs inside `vendor-sync-command` and
`claude-md-sync-command`): this job installs kit commits resolved seconds
ago, and a git dependency's `prepare` script is exactly the code nobody
reviewed. A consumer whose dependency genuinely needs its install script
passes its own command, and says why beside it.

Same rules as family-ci: edits land in every pinned consumer's bump when its
pin rolls — treat them like kit API changes.

## Tree-shaking in the vendoring generator (esbuild since 0.16.0)

`--pick` / `--global Name:picks` narrow the emitted BODY, not just the
exposed API. The REACHABILITY analysis is esbuild's (exact-pinned in
`dependencies`, resolved lazily so the stamper/bumper bins never load it):
`treeShakeKitSource` writes the kit plus a synthetic entry that re-exports
exactly the picked names into a temp dir and bundles it with tree-shaking
on, `minify: false`, `format: esm`. A narrowed body is therefore esbuild's
reprint — comments dropped, `const` lowered to `var`, quoting normalized —
and consumers' committed narrowed copies are bundler output, reviewed as
such. It runs for ALL THREE formats; a narrowed esm build ends in one
aggregate `export { … }` line (the only form that can carry an alias).
(A fourth format, `bare`, existed through 0.18.x with zero consumers and
was removed in 0.19.0 — don't re-add it without a consumer in hand.)

The hand-written shaker this replaced — a character-level lexer, statement
segmentation, an identifier-reachability walk — had the worst failure mode
this repo has: **exit 0, a plausible vendored file, and a `ReferenceError`
at load in the consumer**, invisible to `vendor:check` because regeneration
repeats the bug. An adversarial audit found six such bugs in one release
(0.13.0); that whole class now belongs to esbuild rather than to this file.

What survives of the old pass, and why:

- `lexKitSource` + `sliceTopLevel` still run — the surface derivation and the
  full-surface `export`-strip (`strippedBody`) need to tell code from comments
  and template literals, and the shake path keeps them purely for their
  refusals. Those refusals (non-declaration top-level statement, missing `;`
  before a fresh statement, `}` followed by `/`, destructuring in a later
  declarator) are LOUD failures, the acceptable kind — none of them can
  silently drop code anymore.
- **The chunker is down to a preamble reader** (0.21.6,
  `readPreambleAndAccount`). It used to build a chunk per statement — attached
  comments, kind, declared names — for the hand-written shaker; once esbuild
  reprinted the surviving declarations, the only caller destructured
  `{ preamble }` and every other field went unread, comment attribution
  (`splitAtFirstBlank`) included. What is left is the file-top preamble
  (esbuild's bundle drops it, so it is re-attached by hand) and the walk over
  every statement that makes `declaredNames` fire its destructuring refusal
  before a byte is emitted. Removing the rest changed no consumer's vendored
  bytes: all 33 committed copies across the eight consumers regenerate
  identically.
- **Policy regions are ordinary code in narrowed builds** (0.20.0). Through
  0.19.x a placeholder/graft/analysis apparatus (~200 lines) kept
  `@jfs-sanitizer-policy:` regions byte-exact inside narrowed output, for
  per-consumer policy checks that were themselves retired at 0.17.0 — it
  defended markers nothing read. Now a narrowed build reprints policy code
  like everything else (values flow from the gated source; an unreachable
  region drops with the rest of the unreachable body), and the generator
  STRIPS the marker comment lines that survive esbuild's reprint, refusing
  if marker text survives anywhere else — a reprinted region must never
  read as a canonical one. The load-bearing gates are the owning kit's own
  `policy:check` over its SOURCE, and the full-surface gate below.
- Post-bundle gate, fail-closed: every picked export's LOCAL must still
  be declared under its own name (the global/cjs surface maps reference
  locals by name, so an esbuild rename must refuse, not ship).

A FULL surface (no picks, or picks covering every export) never goes near
the bundler: verbatim source, byte-for-byte as always — which is why
re-pinning this CLI is not a re-vendor event for any full-surface copy. A
kit that does not declare `"sideEffects": false` is never shaken either.
Determinism holds because esbuild is pinned exactly and invoked with fixed
options in a fixed relative layout; `vendor:check` still diffs
regeneration against the committed copy.

## The buildless-module-graph gate (`@jfs/vendor-cli/module-graph`)

Five apps in the family ship `<script type="module">` with **no build step**,
so the BROWSER resolves the import graph. If one specifier resolves to nothing
— or one `import { x }` names an export its source no longer has — the browser
instantiates NOTHING: blank page, no partial render, and the service worker
re-serves the same broken shell from cache. Nothing in an ordinary CI run sees
it. ESLint parses each module in isolation and never resolves a specifier;
vitest transforms ESM through esbuild, so a missing named import arrives as
`undefined` rather than a link error. JFS-Sports measured exactly that: a
renamed export left `eslint`, `node --check`, `node build.js` and the whole
vitest suite green.

`module-graph/link-module-graph.mjs` links a graph with V8's own resolver
(`vm.SourceTextModule`, stopped before `Evaluate()` — no DOM, no module body
runs, no new dependency) as a CHILD PROCESS, because
`--experimental-vm-modules` has to be set at process start and neither
`node --test` nor vitest sets it. `module-graph/index.mjs` is the parent-side
API: `linkGraph` / `linkGraphs` (multi-entry, optional dynamic-import
fixpoint), `listModuleFiles`, `findOrphans`, `outsideModules`, and `linkProbe`.

**Why it lives here and not in a kit.** It is DEV tooling — every repo already
carries this package as a devDependency, and the family's own extraction bar
says to prefer growing something existing over minting kit #6. It ships under a
subpath export, so no consumer's `import { … } from '@jfs/vendor-cli'` changes.

It was extracted from three hand-copied consumer copies. JFS-Sports' and
market-monitor's were byte-identical; Surf-Tracker's had drifted nine lines
behind and never received the `initializeImportMeta` hardening the other two
carry — forward-drift that no reconciliation ever walked back, which is the
half of the extraction bar that isn't "a third consumer".

Two properties to keep when editing:

- **`linkProbe` is not a convenience.** A linker that reported `ok: true` for
  everything would satisfy every assertion in all five consumer suites at once,
  so each consumer keeps two meta-tests proving it still fails on an
  unresolvable specifier and on a missing named export. `linkProbe` is what
  makes those two lines each instead of thirty.
- **`followDynamic` stays off by default.** `import('./x.js')` is invisible to
  a static link, so a lazily-imported subgraph is its own entry. Following it
  can only ADD reached modules — which LOOSENS an orphan check and TIGHTENS an
  outside/stray check — so it is the caller's decision, not a silent default.
  Only market-monitor needs it today.

## Lint

`npm run lint` (ESLint flat config, `eslint.config.mjs`); CI runs it before
the suite. This was the LAST code in the family to get a linter and the one
with the most leverage: every vendored copy in every consumer repo is this
package's output, and the generator's worst historical failure mode is exit 0
plus a plausible file plus a `ReferenceError` at load in the consumer —
which `vendor:check` cannot see, because regeneration repeats the bug.

Two findings, both fixed: `preserve-caught-error` on the two places that
catch an API failure and throw a composed message without attaching
`{ cause }`. Both are the git-then-API fallback paths in pin resolution
(`resolveHeadSha`, `verifyKitPins`), so the error a user actually sees when
BOTH transports fail now carries the original stack rather than only its
message text.

`test/fixture-kit/**` is ignored, and must stay ignored: those files are
INPUTS to the generator, deliberately odd — a top-level `$`, semicolon-less
declarations, policy marker regions — precisely so the generator's refusals
can be tested. Linting them would report the fixtures' whole purpose as
errors.

`no-control-regex` and `no-regex-spaces` are off: the lexer and the
sanitizer-policy machinery match control characters and known multi-space
indents in emitted output, so both rules fire on the subject matter rather
than on mistakes.

## Release (`.github/workflows/release.yml`)

The third reusable workflow, alongside `family-ci.yml` and
`kit-pin-bump.yml` (and `dependabot-merge.yml`, below): tag `v<version>` from `package.json` and open a GitHub
release, once per new version, on main. Callers keep only their triggers, the
`contents: write` grant (a called workflow cannot elevate its own token) and a
`title` input.

Seven repos hand-copied this and **all seven drifted**, in a clean ladder:

| repo(s) | what its copy had |
| --- | --- |
| the four kits | the bare version — plain `push`, nothing else |
| Weather | + `workflow_dispatch` backfill |
| vendor-cli | + `concurrency`, + `persist-credentials: false` |
| JFS-Sports | + **gate on CI success**, + validated-SHA pinning, + `set -euo pipefail`, + create-race handling |

The one that matters is JFS-Sports': its comment records that "a plain push
trigger tagged and published a release for a red main". **Six of the seven
could still do that** — including this repo. The reusable workflow is the
union, so consolidating propagates that fix to every consumer at once.

Four details worth not undoing:

- **The CI gate reads the caller's event.** A called workflow inherits the
  triggering event, so `github.event.workflow_run.conclusion` works here even
  though the `workflow_run` trigger is declared in the caller. The caller's
  `workflows:` list must match its CI workflow's `name:` exactly — which is
  `Test` in the kits, `Tests` in JFS-Sports and `CI` in the apps, so it cannot
  be defaulted.
- **The branch guard is doubled on purpose.** `workflow_run` fires for a CI
  run on ANY branch, so a caller needs `branches: [main]` on its trigger — and
  the reusable workflow ALSO checks `workflow_run.head_branch` against the
  repository's default branch, because a caller that forgets would otherwise
  tag a feature-branch commit and publish a release from unmerged work. Manual
  dispatch is exempt: that ref is chosen deliberately.
- **`ref` is the third path in, and it is not a trigger.** A sibling
  automation that has just merged a version bump calls this workflow with
  `ref:` set to that commit, and the CI gate steps aside — because the merge
  it made is precisely the one that announced nothing for the gate to read
  (see "Kit pin bump" above). Nobody else can reach it: a called workflow runs
  against the CALLER's repository with the caller's token, so the only ref a
  caller can hand over is one of its own. `ref` also wins over
  `workflow_run.head_sha` for the checkout and the tag target, for the reason
  that pinning exists at all — the tag lands on the commit that was validated,
  never on a newer one.
- **The existence check is advisory, not a lock.** The concurrency group
  serialises one repo's runs, but a tag can still arrive between the check and
  the create, so a failed `gh release create` re-checks and treats "it exists
  now" as success. The goal is that the tag exists, not that this run made it.

A version of `undefined` or `null` is refused beside an empty one (0.24.1):
that is what node prints for a file with no version field, and
`vundefined` would have been tagged.

Treat edits like kit API changes. One reaches a consumer when this repo
releases it and that consumer's pin rolls, so **any PR here that changes a
reusable workflow or a shared action bumps the version**; without a new version
nothing is tagged and the edit reaches nobody. The version guard does not ask
for it (`.github` is not in `version-guard-paths`, or every Dependabot action
pin would go red); the monitor's sixth question does.

## Dependabot merge (`.github/workflows/dependabot-merge.yml`)

The family's **fourth** reusable workflow. Dependabot's PRs trigger
`pull_request` CI on their own (a bot's push does, a `GITHUB_TOKEN` push does
not) but that run's token is read-only, so nothing could merge them: the
family review found three sitting a week old across two repos, one of them
the fix for a HIGH prod-audit failure that had CI red on main. Each repo now
triggers this on its CI workflow completing (`workflow_run`, the same
name-must-match rule as `release.yml`); it merges when the run is green, the
PR is Dependabot's own, and every bump it carries is minor or patch. A MAJOR
bump, or a body the parser cannot read, is left open. "Major" is read from the
title and body AND from the commit metadata's `update-type`: a held major that
a session then lands by hand comes back RETARGETED — the same ungrouped PR,
titled as a patch, over metadata still saying semver-major — and before the
metadata was read, the ungrouped-production rule below took that for a
security update and merged it (Surf-Tracker #291, 2026-10-07: @netlify/blobs
11.1.1 → 11.1.2, a second production deploy no session had read).

**So is a grouped npm version update that bumps a direct production
dependency** (`hold-production`, default true, since 0.22.0 — the family
audit's FAM-4). A merge to main deploys, production dependencies run in the
functions that hold the keys, and the suites fake the network, so green CI
cannot vouch for a release; a session reads it and merges by hand. The test
is Dependabot's own commit metadata — `dependency-type: direct:production`
beside a `dependency-group:` — not a group name, so it needs nothing from the
caller. An ungrouped production PR is a security update (the family groups
every minor/patch version update) and still merges: John's News drew that
line first in its own caller, and FAM-4's recommended fix has the same shape.
`indirect` bumps and GitHub Actions bumps are not held; an npm PR with no
readable metadata is. `test/dependabot-merge.test.mjs` runs the workflow's
real script against a fake `gh` and holds every one of those branches.

**A grouped development update is held too when its lockfile moves a
production entry** (since 0.24.1). The rule above reads names, and the names
are only what Dependabot set out to bump; one lockfile serves both trees. The
workflow's premise was that development dependencies never reach production.
Three of the 54 development groups the family had merged by 2026-12-25 moved a
package that production installs: John's News #132 merged a new `linkedom`,
which its article extractor also needs, 57 seconds after it opened, and
market-monitor #512 and #519 moved `tldts-core`. So for an npm group whose
every `dependency-type` is `direct:development`, the step reads
`package-lock.json` at the PR's merge base (from the compare endpoint, not
current main) and at its head, through the API with the raw media type, and
compares the entries of `packages` that do not say `"dev": true`. One added,
removed, crossed between the trees, or with another version, tarball or
integrity holds the PR, named in the log, the step summary and the digest. The
job still has no checkout. A repo with no lockfile (Weather) has nothing to
compare and merges. A lockfile that cannot be read or parsed makes a **red
run**, not a hold and never a merge: it says nothing about the PR, and
re-running the job settles a one-off API error. Ungrouped PRs are not asked,
on purpose: fourteen of them moved production entries over the same time, and
a security update should land.

**A merge refused because the base moved is retried, up to four attempts five
seconds apart** (since 0.24.1), each with `--match-head-commit`. Dependabot
opens one PR per workflow path, their CI finishes seconds apart, and GitHub
refuses the second merge with "Base branch was modified. Review and try the
merge again." Weather #185, pwa-kit #66 and availability #17 stood open and
green from 1 to 25 December for that one refusal. Any other refusal still
fails at the first attempt.

**A held npm PR gets a review digest** (since 2026-11-02). The merge step
records why it held (`held` = production / transitive-production / major /
unreadable) and a second step comments once on the PR with what a reviewer
checks first, per package: the release's age, install-time scripts (new ones
flagged), maintainer changes, dependencies added or dropped. Before it, the only signal was a step
summary nobody reads, and on 2026-11-01 three held production PRs were merged
in fifteen seconds with no review recorded. It reads registry metadata only
(`npm view` runs no package code), validates every name and version from
Dependabot's text before passing it as an argument with no shell, wraps names
in code spans (a bare `@netlify/blobs` would mention a team) and posts no
maintainer email. It is `continue-on-error`, and a marker naming the version
set, with a hash of the production entries that moved when the hold is about
those, keeps a rebase that changes neither from posting twice. The same suite
runs it against a fake `gh` and `npm`.

**The merge is made as the family App where the repo holds its two secrets**
(since 0.22.5). Branch protection has refused every merge the default token
makes since 2026-11-02, Dependabot's included. So a caller passes
`FAMILY_BOT_APP_ID` and `FAMILY_BOT_PRIVATE_KEY` by name, the workflow
declares both optional, and the job mints the token `land-bot-pr` mints.
That token covers this one repository, with `contents` and `pull-requests`
write and no `workflows`. The two mint steps are held equal by
`test/dependabot-merge.test.mjs`. A step `if:` cannot read `secrets`, so the
job env carries only whether each secret is set (`'true'` / `'false'`). The
two conditions read that: neither set keeps the default token, and its merge
is refused. One set fails the job. Both set mints the token. The key is safe
in this job because the job runs nothing from the repository, only `gh` and
`npm view`, and the tests hold that too. The digest comment keeps the default
token. The callers' `workflow_run` trigger runs in the base repository's
context on the default branch, so the job reads the `family-bot`
environment's secrets (which only the default branch may use), not the
repo's Dependabot secrets. The step log names the identity it merged as, so a run
that should have used the App and didn't says so. Every family repo with a
Dependabot caller, this one included (`dependabot-merge-self.yml`), passes
the two secrets.

Every npm repo pairs it with a `.github/dependabot.yml` — npm monthly (the
owner's decision of 2026-11-01), minor and patch grouped with production apart
from development, monthly `github-actions`, a 7-day cooldown — and the
`@jfs/*` git pins stay the kit-pin bump's. The production group matters only
where a repo has production npm dependencies (market-monitor, John's News,
Surf-Tracker, FlightCheck and this repo, on 2026-10-01): with one catch-all
group, every month a production release would hold the dev bumps with it.

**Action pinning policy**, stated here because the review found it applied
inconsistently: first-party `actions/*` are referenced by major tag (they
are maintained by the platform the runner belongs to, and a SHA there buys
nothing the tag does not), and every other action is pinned by full SHA
with the version in a trailing comment — `peter-evans/create-pull-request`
in `kit-pin-bump.yml` is the model. The monthly `github-actions` Dependabot
entry is what keeps both shapes fresh.

## The canonical family-maintenance text, and the two gates on it

`family/maintenance.md` is the second canonical text, beside
`family/family-conventions.md`, and it works the same way: every repo's
`MAINTENANCE.md` carries it verbatim between `<!-- jfs-family-maintenance:start
… -->` / `:end` markers, rewritten wholesale by `jfs-maintenance-sync`. It holds
what is true of EVERY repo — what the four reusable workflows land and the three
gaps they leave, the four cadences, the major-bump triage and its classes of
proof, "Green CI is not delivered", and what a maintenance session must not do.
The repo-specific half — that repo's own automation inventory, its upstreams,
its invariants, its diagnosis ladder, its deferred majors and its run log — is
hand-written above the block.

`claudeMdSync` and `maintenanceSync` are one `syncMarkedBlock` pass with
different arguments, so the marker handling and the mangled-marker refusal
cannot drift between them. `test/maintenance-sync.test.mjs` pins one property
the CLAUDE.md twin does not need: **the two marker pairs must never be a
substring of one another**, or one sync would find the other's block and eat it.

**`jfs-maintenance-sync` refuses to CREATE `MAINTENANCE.md`**, where its twin
happily appends to a CLAUDE.md that lacks a block. The file is half canonical
and half repo-specific, and one holding only the family block would satisfy the
gate while documenting nothing — the hollow pass the protocol's own "do not let
a check pass quietly" rule forbids. Write the repo-specific half first.

Two family-CI steps enforce it, both behind ONE opt-in input,
`maintenance-check`:

- `bin/maintenance-sync.mjs --check` — the canonical block is current.
- `tools/maintenance-doc-check.mjs` — the repo-specific half is still TRUE of
  the repo: every `npm run` it names is a real script, every workflow and path
  it names exists, every cron it quotes is the cron that actually fires. A
  maintenance doc is trusted, so a stale claim in one is worse than a gap — a
  session follows it instead of looking. Deliberate mentions of things that do
  NOT exist (recording an absence is one of the most useful things such a doc
  does) go in a `<!-- maintenance-check:allow` block, and **an entry with no
  reason after `#` is itself a finding**. Inline code outside fenced blocks is
  not scanned for paths, on purpose: docs name modules, globs and identifiers
  that are not files, and a check with false positives gets disabled.

`maintenance-check` defaults **false**, unlike `claude-md-check`'s true, for the
reason spelled out under "The canonical family-conventions text" below: once
the canonical text changes here, every opted-in consumer goes red as its
`uses:` pin rolls to that release, until it re-syncs. (Until 2026-11-13 the
gates read vendor-cli's main, and it was every consumer the same day.) A repo
opts in in the same PR that adds its `MAINTENANCE.md`, and a repo joining the
family is never instantly red for a file it has not written.
The same rule applies to editing `family/maintenance.md`: the edit and the
re-sync of every consumer are ONE piece of work, in the same session.

## Who watches the watchers (`tools/family-liveness.mjs`)

The four reusable workflows keep fifteen repos maintained with the owner away,
which makes a silent failure IN them the highest-severity failure mode in the
family — and nothing watched them. A scheduled run that fails produces no
issue, no comment and no message anyone reads.

Measured on 2026-09-22: the weekly kit-pin bump had failed on **every**
scheduled run for four to five weeks in four repos, from two unrelated causes,
in silence.

- **pwa-kit, fetch-kit, Netlify-kit** each resolved the pins, re-vendored,
  committed and PUSHED `auto/kit-pin-bump` — then could not open a pull request
  (`GitHub Actions is not permitted to create or approve pull requests`, a
  per-repo setting under Settings → Actions → General). Correct work delivered
  nowhere, three times over. Their `@jfs/vendor-cli` pins sat at 0.21.3 against
  0.21.6, and because each kit's vendor shim resolves the CLI from INSIDE the
  kit, every consumer re-vendoring those kits ran a stale generator.
- **JFS-Sports** died 16 seconds in, before the PR step: its check-command
  starts with the `fetch-data.mjs` scripts, which git-fetch a private orphan
  branch, and `kit-pin-bump.yml` did not export `GITHUB_TOKEN` to its check step
  while `family-ci.yml` did — so the SAME command passed in CI and failed in the
  bump. Fixed here; the env block is on both workflows' check steps now, and
  the comment on each says to keep them in step.

The section above this one already records this class happening once before
(three kits dying on `Missing script: "vendor:sync"` for two weeks) and being
fixed at the source. It recurred anyway, by a different mechanism, because **a
fix is not a monitor.** So `tools/family-liveness.mjs` asks the protocol's four
weekly questions mechanically across every repo: did each repo's last
*scheduled* run of each workflow succeed (per workflow, not per repo — a repo
whose CI is green while one cron has failed for a month reads healthy otherwise);
is any `auto/*` branch stranded with no PR; does any `@jfs/*` pin lack a kit
commit older than the repo's own last kit-pin-bump run (`pinVerdict` — the
commit-count rule it replaced, "more than one behind", assumed every repo
bumps weekly, so it would report market-monitor between its monthly runs, and
on 2026-10-01 it reported Art-Gallery- for news-kit commits that landed after
its Monday bump); is any bot PR older than a week, or red or conflicted at any
age. In the first question, a dispatch of a scheduled workflow on the default
branch newer than its last scheduled run decides instead — it is the same
automation run by hand, and without it JFS-Sports' 2026-09-21 failure was
still reported on 09-28 after a green dispatch on 09-22 had fixed it. Beside the first question it asks whether the
newest non-scheduled run of any workflow on each default branch is red —
the failure a canonical-text edit HERE causes, consumer after consumer red on
push and PR CI as its pin rolls (thirteen at once, before the pins), none of
it a scheduled run — and whether GitHub has
disabled a workflow for inactivity, since a disabled cron's last run reads
green for ever.

**Two more questions since 0.24.1**, both from the 2026-12-25 review. Are any
repo's Dependabot alerts switched off (`alertsVerdict`)? Seven were, so an
advisory in those trees raised no security PR, and five of the seven had no
green CI run from 1 to 24 December, when a session moved the packages their
audit gate was red on. And, in this repo alone, has a reusable workflow or a
shared action changed on main and waited more than three days for a release
(`unreleasedWorkflows`)? Consumers pin a release, so such a change reaches
nobody while reading as delivered. It compares main with the highest `v` tag
and counts only what consumers call: `CONSUMER_WORKFLOWS`, which the suite
holds to the files on disk, and `.github/actions/`. A `kit-pin-bump.yml` whose
only difference is its own nested `release.yml` pin does not count, because
Dependabot rolls that line after every release and would ask for another one
for ever.

**A bot PR held on purpose is listed, not reported — on a label AND a
record.** Some bot PRs stay open by decision: a major the protocol's triage
said to hold, with the reason and the lifting condition in that repo's
`MAINTENANCE.md` (Surf-Tracker #256, `@extractus/article-extractor` 9.x, is
red BY DESIGN because the gate test written for it fails on 9.0.1; #273 is
`@netlify/blobs` 11). Reported every Monday, such a PR keeps the run red with
nothing for a session to do, and an alarm that is always on trains everyone to
stop reading it. So an open bot PR carrying the label `hold` goes to the
report's "Held (recorded in MAINTENANCE.md)" section and the per-repo table's
held column instead of the stale and red/conflicted findings — but only when
the repo's `MAINTENANCE.md`, read on the default branch, names it as
`#<number>` in its repo-specific half (the synced family block records no one
repo's decision, so a number there counts for none). The file is read only in a
repo that has such a PR, once, inside the contents scope the token already has;
labels ride on the pulls list payload, so there is no new endpoint. A family
whose only open business is recorded holds exits 0. The label is how a session
SAYS a PR is held; the record is what the monitor checks.

`.github/workflows/family-liveness.yml` runs it daily at 08:10 UTC (since
2026-11-05; it was Mondays and the 2nd, and weekly left the Bears refreshes
stuck from a Tuesday with nothing due to say so until the next Monday). 08:10
is ~90 minutes after the monthly 06:41 bump, so the 2nd's run observes that
month's bump the same morning. Daily is not a daily comment: the report ends
in a fingerprint of its findings, built from stable keys rather than the
wording (which carries ages), and the issue step comments only when it
differs from the last report's or that report is a week old. Question 4 also
asks whether any open PR, bot or person, has been green and mergeable on its
head for over 24 hours and is still open (`readyPulls`): finished work nobody
landed, which is what market-monitor #479 was for three days. A recorded
hold mutes it, on the same two conditions as below. The workflow opens ONE
rolling issue here when something needs a session. One issue in
the hub rather than a notification in thirteen repos: per-repo notifications
would need an `issues: write` grant in each, and the notifier's own failure
would be silent. The run itself also goes red, because a green run with an
issue attached is the same invisible signal again. A healthy run (exit 0)
closes the issue with the healthy report as its last comment, so an OPEN
issue always means a session is needed now.

Six properties not to undo:

- **It needs a PAT** (`FAMILY_READ_TOKEN`; read on contents, actions,
  pull-requests). A repo-scoped `GITHUB_TOKEN` cannot see its siblings.
- **Every call stays inside that scope.** A PR's verdict comes from the
  workflow runs on its head commit, not from the check-runs endpoint, which a
  fine-grained token reads only with the Checks permission — a 403 there would
  have made every repo with an open bot PR could-not-check.
  `test/family-liveness.test.mjs` stubs that endpoint to 403 to hold it. The
  one exception is the Dependabot alerts endpoint, whose permission the token
  does not have and is not asked for: with a GitHub App's token, GitHub
  answered "Dependabot alerts are disabled for this repository." for exactly
  the seven repos with alerts off and "Resource not accessible" for the eight
  with them on (2026-12-25). The second is read as "not disabled, as far as
  this token can see": not a finding, not could-not-check, and `not off`
  rather than `on` in the table. Any other failure there is could-not-check.
  The monitor's own personal token had not asked by then: MAINTENANCE.md,
  "What nothing watches", says what its first report must show before
  `not off` can be believed.
- **It never judges its own workflow.** Its run goes red on every finding and
  every could-not-check, so reading `family-liveness.yml`'s runs here would
  latch it: one bad Monday reddens the run, the next Monday reports that red
  run and reddens its own, and a healthy family never reads healthy again.
  `judgedWorkflows` drops that one path in this repo only;
  `test/family-liveness.test.mjs` holds it, with the same red runs on
  `test.yml` as the control that this repo is still watched.
- **A label alone never mutes; the recorded reason is checked.** A `hold`
  label that `MAINTENANCE.md` does not back is itself a finding ("held
  without a recorded reason"), and the PR is judged exactly as if it carried
  no label. A missing or unreadable `MAINTENANCE.md` is could-not-check
  (exit 2), and mutes nothing meanwhile. A person's PR is not question 4's
  business with or without the label. `triageBotPulls` and `recordsPull`
  decide it, and `test/family-liveness.test.mjs` holds every branch —
  recorded, unrecorded, 404, 403, a person's PR, no label — each
  mutation-checked. Making the label sufficient on its own would give any
  session a silent mute for exactly the PRs this question exists to surface.
- **No `npm ci`.** The script is dependency-free so a broken lockfile or a
  failed install can never blind the monitor — the same reasoning as
  Surf-Tracker's health check, written after a 54-day silent content outage.
  The hold rule made it import one sibling, `tools/maintenance-doc-check.mjs`
  (for `splitDoc`, the one definition of a MAINTENANCE.md's repo half), and
  `test/family-liveness.test.mjs` holds the whole import graph to `node:`
  builtins and files under `tools/`, so the reuse cannot smuggle a dependency
  in.
- **Exit 2 is COULD NOT CHECK, and outranks a clean result.** No token,
  insufficient scope, or an API failure exits 2, never 0, and a partial look
  never reports the family healthy on the strength of the repos it did read.
  `test/family-liveness.test.mjs` pins that, because an unconfigured monitor
  reporting success is the one failure mode that makes it worse than nothing.

## Kit extraction policy (the bar for kit #6)

The family is **five kits** today — news-kit, pwa-kit, netlify-kit,
fetch-kit, and this one — so the next new one would be #6. (It read "#9"
until dom-kit and modal-kit were absorbed into news-kit at v0.12.0 and
archived, and "#7" until cache-kit was absorbed into fetch-kit at v0.2.0
and retired; if you change the roster, change this number with it.)

The family's per-repo overhead — CI, pins, vendoring, release tagging, a
CLAUDE.md — is a permanent fixed cost that scales with repo count, not with
usage. The short version of the bar lives in the synced block below and in
every consumer's CLAUDE.md; the reasoning: a new kit is justified only by a
third consumer AND demonstrated drift pain, because two repos copy-pasting
a helper is strictly cheaper than a sixth kit until drift actually bites.
When shared code does clear the bar, prefer landing it in an existing kit
(news-kit has absorbed river + source-menu + sanitize; netlify-kit absorbed
the Anthropic client) over creating a new repo.

## The canonical family-conventions text

`family/family-conventions.md` is the single source for the marked block at
the bottom of every repo's CLAUDE.md (including this one). Edit it here,
bump the version, and consumers pick it up via `jfs-claude-md-sync` — family
CI fails any repo whose block has drifted. The block is deliberately short:
only conventions that are truly family-wide belong in it.

**Family CI checks the block against the vendor-cli commit the consumer's
`uses:` names — which was MAIN until 2026-11-13.** `family-ci.yml` clones
this repo into `.jfs-family/vendor-cli` at the commit it was called at (see
"Family CI" above) and runs `claude-md-sync --check` from there. While every
caller said `@main`, the moment an edit to the canonical text merged here
every consumer's next CI run — a Dependabot PR's, a session's dispatch,
anything — failed its conventions check, and stayed red until that
consumer's CLAUDE.md was re-synced. That happened twice (the Look & feel
section, then the Service-worker-updates and Dependencies sections:
thirteen repos red at once; a third edit, on 2026-10-01, rewrote the
Service-worker-updates and Dependencies sections and the protocol's hold
rule). With the callers pinned, the edit reaches a consumer when
Dependabot rolls its `uses:` pin (monthly, behind the 7-day cooldown), and
it is that rolling PR that goes red until the block is re-synced — a
quieter failure, and one that holds the pin PR open. The monthly kit-pin
bump does carry a re-sync, from the npm pin, but on its own date. So the
change to the canonical text and the re-sync of every consumer are still
ONE piece of work, in the same session: merge the vendor-cli change, then
in each consumer run
`node <vendor-cli checkout>/bin/claude-md-sync.mjs` and
`node <vendor-cli checkout>/bin/maintenance-sync.mjs` from the repo root
(each syncs the CWD's file), and in the same PR move that repo's `uses:`
pins to the release that carries the edit: the gate reads the pinned commit,
so a block newer than the pin fails it just as an older one does (checked
2026-12-25). Open the PR, dispatch CI, merge. Docs only, so no consumer version
bump.

## The canonical sanitizer policy

`family/sanitizer-policy.json` is the single source for the family's
security-critical sanitizer constants: the blocked-tag list that dom-kit's
`_BLOCKED_TAGS` and news-kit's `DEFAULT_BLOCKED` used to hand-mirror (and
drifted on once — MATH), and the URL control-character strip regex that
existed three times across the two kits. Each kit carries the constants
between `// @jfs-sanitizer-policy:<region>:start` / `:end` markers and
regenerates them with `jfs-sanitizer-policy-sync` (start-marker params pick
the kit's casing/quoting); the kits' CI runs the `--check` mode and fails on
drift. Edit the JSON here, bump the version, and re-pin + re-sync the kits.

Since 0.17.0 the gate also runs **inside the vendoring generator**: a kit
SOURCE carrying a policy marker is validated against the canonical JSON
before anything is written or checked, so a pin to a kit commit whose
regions drifted is refused rather than vendored. It gates on the source,
not on the emitted copy, and that distinction shipped as a real hole: from
0.20.0 to 0.21.1 the check keyed off the EMITTED bytes, and since 0.20.0 a
NARROWED copy carries no markers at all — the graft that used to preserve
them was retired, its reprinted policy values flow from the source, and the
generator strips the marker comment lines so a reprint can never read as a
canonical region — so every `--pick` generation skipped the gate while the
full-surface copies, already verbatim, were the only ones checked. That is
backwards from where the risk is: the narrowed ESM copies are news-kit's
browser-shipped sanitizers in Art-Gallery-, market-monitor and John's News.
`test/test.mjs`'s policy-gate case now drives the narrowed shapes too.
Because every consumer's `vendor:check` regenerates through this CLI, the
gate re-runs on every consumer CI run for free — which is why the
consumer-side `policy:check` scripts were retired (the kit-side
`policy:check` in news-kit's own CI remains the load-bearing source gate).
Don't re-add per-consumer policy:check wiring; the choke points cover it.

<!-- jfs-family-conventions:start — managed by jfs-claude-md-sync; edit family/family-conventions.md in @jfs/vendor-cli -->

## Family conventions

These conventions are identical across every repo in the @jfs family. The
section is managed by `jfs-claude-md-sync` (@jfs/vendor-cli) and checked by
family CI — edit `family/family-conventions.md` in the vendor-cli repo, not
here.

### Pull requests

Open pull requests **ready for review — never as drafts.** This applies to
PRs opened by automated Claude Code sessions too: some hosted environments
default to creating drafts, so mark the PR ready as part of opening it
rather than leaving it for a follow-up.

### Session autonomy

These repos are worked by automated Claude Code sessions with the owner
away, so a session that stops to ask has usually failed at the task. Every
repo's `.claude/settings.json` carries the family allowlist and
`acceptEdits`, so the ordinary tools of the job — reads, edits, git, the
npm scripts, the GitHub API — run without a permission prompt. Use them.

Ask a follow-up question only when proceeding either way would be wrong: a
genuine product decision, or an ambiguity whose two readings produce
materially different work. Routine calls — naming, file placement, patch
vs. minor, which helper to extract — belong to the session: pick the
obvious one, say so in the PR body, and keep going.

Merging is the session's job too. Open the PR ready for review, dispatch
CI, and squash-merge it once that run is green on the head commit. A
finished, green PR left open for a human to click is the outcome this
section exists to prevent. The gate itself does not move: green CI on the
head commit is still the precondition for every merge, and a red run means
fix it and re-dispatch — never merge anyway, and never park it and ask.

### Kit extraction bar

Extract shared code into a NEW `@jfs/*` kit only when both hold: a third
repo needs the same code, AND drift between the existing copies has already
caused a real bug or a manual reconciliation. Until then, copy-pasting
between two repos is cheaper than a new repo's permanent CI, pin, and
vendoring overhead. Prefer growing an existing kit over minting a new one.

### CI on automated pull requests

A push from an automated session does not fire `pull_request` workflows, so
a session-opened PR starts with no CI run of its own. Every repo's CI
workflow carries `workflow_dispatch:` so the session can run the same checks
by hand: dispatch CI on the branch, and do not merge until that run is green
on the head commit. A merge with no CI run defeats every gate the family
maintains.

### Look & feel baseline

These are mechanical UI rules, not a shared design system — each app keeps
its own look. They exist because each was violated in at least one family
repo and shipped as a real defect.

1. `env(safe-area-inset-*)` and `viewport-fit=cover` travel together — using
   one without the other is a bug (the insets resolve to 0 without it, and
   `black-translucent` status bars need it).
2. Every app has a global `:focus-visible` rule and sets
   `-webkit-tap-highlight-color` deliberately.
3. The `theme-color` meta, the manifest `theme_color`, the manifest
   `background_color`, and the app's `--bg` all agree (with a dark variant
   where the app has a light mode).
4. The version badge lives in the header and is rendered from build config,
   never hand-typed in HTML.
5. Webfonts are either self-hosted (subset, preloaded, `font-display: swap`)
   or absent — a font-family the page doesn't load must not be named first
   in a stack.

### Service-worker updates

A new build is never applied under the reader mid-session: no reload, no
swap of the controlling worker while a page is open. The worker registers,
the page shows a "new version" pill, and the new build takes over on a
gesture (the pill) or on the next launch. One mechanism satisfies that: a
worker that WAITS — no `skipWaiting()` in install. The pill reads
`registration.waiting` when it is TAPPED (after a second deploy, the worker
it was first shown for is redundant), posts it `SKIP_WAITING`, and reloads
on `controllerchange`, on that worker turning redundant, or at a ceiling of
seconds — never a sub-second timer, which reloads onto the old build; with
nothing waiting it just reloads. The worker's activate skips its cache prune
while a newer worker is installing or waiting. A worker that activates on
install but never `clients.claim()`s does NOT satisfy the rule, whatever its
pill does: activation hands every page the registration already controls to
the new worker (the SW spec's Activate step — `claim()` only concerns pages
no worker controls; measured in Chromium), and the open page then fetches
through the new build. The apps still on that model, pwa-kit's
`createServiceWorker` default among them, move to the waiting worker one at
a time; never half-migrate one — a pill that posts `SKIP_WAITING` at a
worker that already activated has nothing to wait for and strands on
"Updating…", which shipped once.

### Dependencies

Every npm repo carries `.github/dependabot.yml` — npm and `github-actions`
both monthly (the owner's decision of 2026-11-01: routine updates are
monthly family-wide; security updates are not scheduled and still arrive
when published); minor and patch grouped, any production dependencies in a
group of their own; a 7-day `cooldown` — and calls the family's
`dependabot-merge.yml` reusable workflow, which squash-merges a Dependabot
PR once the repo's CI is green on it and every bump in it is minor or
patch. It leaves open every MAJOR, and every grouped npm version update
that bumps a direct production dependency: those run where the keys live
and the suites fake the network, so a session reads each package's release
notes and merges it by hand. A security update arrives ungrouped and still
merges on green — which makes the grouping load-bearing. Dependabot never
touches the `@jfs/*` git pins; the kit-pin bump owns those (monthly, on the
2nd). First-party `actions/*` are referenced by major tag; every other
action is pinned by full SHA.

<!-- jfs-family-conventions:end -->

## Session preferences (jsvolos63)

- Always present times relating to usage limits or resets in US Central
  time (CT), converting from UTC (note CST/CDT as applicable).
