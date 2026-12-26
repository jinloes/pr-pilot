# Review benchmarks

Key design decisions moved from [ARCHITECTURE.md](../../ARCHITECTURE.md). Each section encodes an
active constraint future code must respect.

### Paired prompt comparisons

Use the repo Node version and JDK 21. Run `node scripts/prompt-budgets.mjs` first for static
budgets and `./gradlew :review-benchmark:stageEval` for the 41 recorded pipeline regressions.
Install webview dependencies (`npm ci --prefix webview`) for the action builders. Then run
from the repository root:

```sh
node scripts/compare-prompts.mjs --baseline HEAD --candidate working-tree --suite quick
node scripts/compare-prompts.mjs --suite contracts
node scripts/compare-prompts.mjs --suite contracts --family verify
node scripts/compare-prompts.mjs --suite contracts --case chat-partial --case fix-repair
node scripts/compare-prompts.mjs --suite contracts --mutation remove-json-only
node scripts/compare-prompts.mjs --suite focused --rule partial-batch-success --mutation disable-rule
node scripts/compare-prompts.mjs --suite full --repeat 2 --output development.json
node scripts/compare-prompts.mjs --suite held-out
```

Quick uses 19 cases; focused uses six per new behavioral rule. Full uses 130 development cases,
including guard deletion and two independent findings. The 24 held-out cases reserve rollback
and test effectiveness; don't tune against them. Six context placements per generated pair are
stress variants, not independent samples. Use the historical benchmark below for real PRs.
CI compares offline contracts and full replay against the first parent (HEAD if unavailable),
publishes Markdown summaries and retains both JSON reports for seven days. An incomplete run
or candidate failure exits nonzero. Baseline-only failures do not block a repair.

Use **trusted revisions only**: comparisons compile and run each revision's review-engine Java
in a separate JVM, with its Markdown, ordered rules and integrity-checked semantic bundle.
Verify and Suggest fix load that revision's `verifyPrompt.ts` from a temporary module.
The benchmark workers, core, other dependencies and UI result parser stay current. Incompatible
revisions can fail compilation or execution; the current engine JAR is not a fallback.
JSON records revisions, snapshot, harness source and corpus hashes, requested
settings, alternating side order, per-case outcomes and stage measurements. Use a fresh output
path or read JSON on stdout; Markdown goes to stderr. Mutation compares a candidate with its own
temporary variant, not HEAD. Besides `disable-rule`, use `remove-cache`, `remove-consumer`,
`remove-counterexample`, `remove-intent` or `remove-dedup`. Frozen replay checks wiring and
exact recorded bodies, **not** wording sensitivity, provider speed or real recall.

Contracts cover 34 examples in 15 families: primary, recall, follow-up, batch, reconciliation,
supervisor, selection, rule, rules, hygiene, critique, diagnostic, chat, verify and fix.
Offline runs check assembled instructions and evidence and exercise each grader against accepted
and rejected answers. They do not measure model behavior. The builder inventory checks distinct
`static String ...Prompt` names in engine Java and exported prompt functions in `verifyPrompt.ts`,
not every overload, bundled rule, optional semantic mode or provider wrapper. Add a synthetic
broken/fixed pair for each escaped defect in `scripts/prompt-contract-cases.mjs` (see the draft
deletion race), keep answers outside `input`, and map new builders in `scripts/prompt-contracts.mjs`.
Offline contract mutations must lose at least one passing case or the check fails. Use
`remove-index-anchor`, `remove-edit-check`, `remove-json-only`, `remove-chat-format`,
`remove-scan-limit`, `remove-zero-drops`, `remove-omission-accounting`, `remove-unclear-keep` or
`remove-missing-target`. The last three guard against double-counting named omissions, deleting
an unclear draft and treating unrelated changes as counterevidence. Pipeline mutation losses
remain advisory. `remove-missing-target` removes both clarification sentences but keeps the
unclear/keep instruction. In mutation reports **baseline** is the intact working tree by default
and **candidate** is the ablation. Check both snapshot and per-case prompt hashes before treating
an ablation as a prior version.
Repeat `--case ID` for exact contract IDs across families, in corpus order. Unknown, duplicate
or family-excluded IDs stop the comparison before any provider call. All scorer controls still run.

`--live` is local opt-in only (refused when `CI` is set). It sends synthetic inputs and prompts
to the selected providers and consumes quota. Use explicit versioned IDs; the CLI rejects
common aliases but cannot guarantee provider-side immutability. For example:

```sh
node scripts/compare-prompts.mjs --suite contracts --case verify-missing --live --provider copilot:gpt-5.6-sol --effort medium --repeat 3
```

Contracts request one completion per case per side per round (204 for the whole suite at three
rounds per provider), without a judge. Confirm the budget **before each live run**. They measure
individual stages, not a full IDE session. Each runs against synthetic post-image files from the
diff, not a Git checkout. `verify-missing` has an empty directory; `verify-unrelated-diff` has
unrelated files but no target. Selection and supervisor are tool-free. Other probes use read-only
tools without inherited MCP or host intelligence.
Ordinary chat includes a completed prior exchange requesting JSON. Verify omits history and the
generated review; Suggest fix models a first question with an active review. Claude and Antigravity
use chat streaming and parsing for all three. Copilot uses the same SDK session and final-message
selection without a UI delta callback. Unlike host defaults, the benchmark pins Copilot and Claude
chat models; effort is requested only on Copilot. `transport` describes the path, not provider
confirmation of the deployed model. Compare snapshot, corpus, harness and prompt hashes before
attributing differences to prompts, especially across fixture changes.

Live passes measure replies separately from assembly. `failureCategory` distinguishes formatting
(e.g. fenced JSON), schema, semantic (e.g. wrong action or arithmetic), evidence and provider
failures. An error or blank response excludes **both** sides of the pair; exit 2 means incomplete.
`cardParsed` records webview acceptance separately: a renderable fenced object still violates a
raw-JSON contract. For parseable Verify cards `verification` retains verdict and action enums
and `evidenceValid` even on formatting failures. Evidence entries must reference an available
fixture file and line range or symbol, not a missing path or search log. An empty list is allowed.
This checks locations, not whether the model read them. Verify fixtures must supply complete
single-hunk files beginning at line one. Review scoring checks raw fields
before engine repairs. Prose citations may use either order (`price.py:3` or `line 3 of price.py`)
or in-file ranges covering the anchor. A bare symbol is not a path-qualified evidence entry.
Repair scoring recognizes a fenced replacement, function or single
diff hunk, not arbitrary equivalent programs; it never executes an answer.

Calibrate separately by provider, pinned model, effort and family. First run identical revisions
with alternating order to measure flip rates, incomplete pairs and latency. Then compare a frozen
candidate on the same cases and a separate set of unseen scenarios. Include all 15 families on
Copilot, Claude and Antigravity; model variants via Copilot do not test the other transports.
Inspect paired losses, gains and unsafe actions manually. Keep post-hoc rescoring separate from
original results. Use independent scenarios, not repeated rounds, as the unit for uncertainty
estimates. Set tolerances from the unchanged runs and validate them on known regressions and
held-out controls before proposing any gate. No live threshold blocks CI.

Reports contain hashes, classifications and timings, not completions. For local diagnosis only,
add `--capture-raw ABSOLUTE_PATH.jsonl` to a live contract command. Choose a **new** file under an
existing private, non-synced directory outside Git, separate from `--output`. The runner resolves
the parent, rejects repository paths and opens exclusively (0600 on POSIX; use a private parent ACL
on Windows). Each completed worker batch adds one JSON line per trial: provider/model, requested
effort, round (1-based), side, revision, ID, hashes and final response, not prompts or tool logs.
Treat answers as sensitive and untrusted. Never upload, commit or paste them into fixtures;
derive synthetic controls instead and delete captures after diagnosis.

For live **pipeline** comparisons supply `--provider copilot:MODEL`
and `--judge JUDGE_MODEL` with explicit model IDs. Repeat `--provider` for a matrix (e.g.
`claude:MODEL`); the judge runs separately on each provider, so choose a supported judge or
run matrices separately. `--effort medium` applies where supported. Default three live rounds
(one offline), `--repeat 1..10`; budget for two reviews per case per round per provider plus
downstream calls and judging. Pin versions rather than aliases. Review inputs exclude answers.

Live pipeline matching requires exact file/line and a one-to-one same-issue judgment. Inspect lost
anchors, new noise and inconsistent pass counts manually before accepting a change; unmatched
findings may expose incomplete labels. Paired metrics omit both sides of incomplete pairs;
null means no denominator. Investigate any lost finding (especially a critical one), worse clean
false positives, precision/recall down over 2 percentage points, or live median/P95/review calls
up over 10/15/15%. These are advisory, not statistical significance tests. Rule metrics count
completed selections, nonempty responses and surviving tags, not causal credit. Stage calls
are executor invocations, not billed requests. Primary bytes estimate the assembled prompt;
wall time includes instrumentation but excludes preparation, JVM startup and judging.
Token, tool and billing telemetry are unavailable.

### Recall benchmark withholds the reference answers
`review-benchmark` is a developer tool, not an engine capability, so it has no RPC, sidecar, or host
wiring. It reviews the exact commit the reference reviewer first commented on, rendering the diff
locally from
`base...commit` rather than fetching GitHub's current PR diff, and it passes blank existing reviews,
prior review, and commit messages so the reference reviewer's comments (or replies to them) cannot leak into the
prompt. Matching requires the same file and a nearby line before the judge may pair two findings, so
the judge can only reject location matches, never invent distant ones.

### Recall benchmark diffs against the base the reference reviewer saw
GitHub reports only a PR's current base. For a stacked PR whose parent was squash-merged, that is
the default branch, and diffing it against the reference reviewer's commit re-reviews the whole stack: one 2-file PR
became a 38-file, 200k-token prompt that exceeded the model limit. The benchmark therefore reads the
base branch's `BaseRefForcePushedEvent` history from the PR's GraphQL timeline and, among those tips
and the current base, uses the one whose three-dot diff to the reviewed commit spans the fewest
commits, skipping tips that already contain that commit. A `base=<sha>` entry after the URL in the
PRs file overrides this. If the history is unavailable, the current base is used, so a GraphQL
failure never fails a PR. Patch-id matching (`git cherry`) was rejected because a stack revised
after review squash-merges different content.

### ReviewBench runs never consult GitHub and delegate scoring
`ReviewBenchRunner` builds the review from the corpus entry only: its title, body, a diff rendered
locally from `base...head`, and a repository profile read from the worktree. Existing reviews, CI,
commits, and linked issues stay blank because the corpus PRs are public and their review threads
could leak golden findings. `note` comments are dropped unless `--include-notes`, since the judge
scores every submitted finding as a true or false positive. Scoring is never reimplemented here:
`scripts/reviewbench.mjs` runs ReviewBench's own judge at a pinned commit, once per round, because
the judge merges every findings file that names the same pull request. Copilot judge models need
`compat.supportsDeveloperRole: false` in the generated pi `models.json`; otherwise pi sends the
judge's instructions as a `developer` message that Copilot's Claude endpoint ignores, and the
matcher returns prose instead of JSON. Per-review diagnostics (critique-dropped findings and stage
lines) go to `<run>/diagnostics/`, never `<run>/findings/`, because the judge reads every file in
the findings directory and would score dropped findings as submitted ones.

### Layered provider canary and stage-isolated golden evals
Full corpus runs (`reviewBenchmark` and `reviewBench`) are too slow and expensive for routine SDK
bumps or inner-loop prompt/rule edits, while unit tests mock the provider runtime. Two lightweight
harnesses in `review-benchmark` fill that gap without adding host or sidecar surface:

- **`providerCanary` (`:review-benchmark:providerCanary`):** Runs a single live end-to-end check
  against `copilot` (the default), `claude` and/or `antigravity` on an isolated temporary checkout and
  6-line diff (`effort=low`, `builtInRules=false`), asserting CLI preflight, live `Source.ACCOUNT`
  Copilot and Antigravity model discovery (which catches SDK/CLI protocol mismatches before falling
  back to a static model list), and valid, diff-anchored `ReviewResult` JSON output.
- **`stageEval` (`:review-benchmark:stageEval` + `StageEvalRunnerTest`):** Replays frozen
  primary-pass JSON from `stage-eval/cases.json` through the real `ReviewPipelineService` stages via
  `ReviewStageReplay`. Deterministic mode runs on every `:review-benchmark:test` with zero model
  calls; `--live` keeps the frozen primary draft (`0ms`) and sends only single-turn downstream
  stages (critique, rule-trigger selection, rule agents, hygiene) to the live CLI.

`BehavioralRuleCases` adds six variants per behavioral rule: defect, fixed, safe alternative,
intentional behavior, insufficient evidence and cross-file. A blank primary isolates downstream
behavior. Deterministic positives supply a recorded rule selection and finding and exercise
restoration after an empty critique. Controls replay empty findings. These are pipeline checks,
not measurements of model reasoning. For example, compare the same model and effort across
revisions using `:review-benchmark:stageEval --args="--only stale-async-completion-defect --only stale-async-completion-fixed --live --json"`.
Live requests consume provider quota.

`exactAnchors` cases reject unexpected and repeated locations and require specified rule tags.
Anchor precision divides expected locations found by returned comments. Clean-case false-positive
rate counts controls with any finding divided by controls run. Both exclude reported incomplete
exact cases and return null without a denominator. Recall and suppression still count all
specified expected and forbidden anchors. Compare elapsed time and downstream live call attempts
(not billed tokens). The Gradle task enables validation-drop diagnostics for expected locations
missing after validation and restoration. A repeated location is not necessarily a semantic
duplicate, and a matching location cannot prove the explanation correct; inspect live results
before drawing quality conclusions.
