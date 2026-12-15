# Review benchmarks

Key design decisions moved from [ARCHITECTURE.md](../../ARCHITECTURE.md). Each section encodes an
active constraint future code must respect.

### Paired prompt comparisons

Use the repo Node version and JDK 21. Run `node scripts/prompt-budgets.mjs` first for static
budgets and `./gradlew :review-benchmark:stageEval` for the 41 recorded pipeline regressions.
Then run from the repository root:

```sh
node scripts/compare-prompts.mjs --baseline HEAD --candidate working-tree --suite quick
node scripts/compare-prompts.mjs --suite focused --rule partial-batch-success --mutation disable-rule
node scripts/compare-prompts.mjs --suite full --repeat 2 --output development.json
node scripts/compare-prompts.mjs --suite held-out
```

Quick uses 19 cases; focused uses six per new behavioral rule. Full uses 130 development cases,
including guard deletion and two independent findings. The 24 held-out cases reserve rollback
and test effectiveness; don't tune against them. Six context placements per generated pair are
stress variants, not independent samples. Use the historical benchmark below for real PRs.
CI compares full replay against the first parent (PR merge base side on merge builds), publishes
a Markdown summary and retains JSON for seven days. A candidate replay mismatch or incomplete
run exits nonzero. A mutation's intended losses are advisory, not a broken candidate.

Both sides run the **current engine** in separate JVMs, swapping Markdown and registered YAML
in revision order without checking out code. Missing required resources or loader mismatches
abort. JSON records revisions, normalized resource, harness source and corpus hashes, requested
settings, alternating side order, per-case outcomes and stage measurements. Use a fresh output
path or read JSON on stdout; Markdown goes to stderr. Mutation compares a candidate with its own
temporary variant, not HEAD. Besides `disable-rule`, use `remove-cache`, `remove-consumer`,
`remove-counterexample`, `remove-intent` or `remove-dedup`. Frozen replay checks wiring and
exact recorded bodies, **not** wording sensitivity, provider speed or real recall.

Only use `--live` with approved resources and configured providers. It sends synthetic inputs
and prompts to the selected providers and consumes quota. Supply `--provider copilot:MODEL`
and `--judge JUDGE_MODEL` with explicit model IDs. Repeat `--provider` for a matrix (e.g.
`claude:MODEL`); the judge runs separately on each provider, so choose a supported judge or
run matrices separately. `--effort medium` applies where supported. Default three live rounds
(one offline), `--repeat 1..10`; budget for two reviews per case per round per provider plus
downstream calls and judging. Pin versions rather than aliases. Review inputs exclude answers.

Live matching requires exact file/line and a one-to-one same-issue judgment. Inspect lost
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
wiring. It reviews the exact commit Mae first commented on, rendering the diff locally from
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
  against `copilot` and/or `claude` on an isolated temporary checkout and 6-line diff (`effort=low`,
  `builtInRules=false`), asserting CLI preflight, live `Source.ACCOUNT` Copilot model discovery
  (which catches SDK/CLI protocol mismatches before falling back to static CLI help), and valid,
  diff-anchored `ReviewResult` JSON output.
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
