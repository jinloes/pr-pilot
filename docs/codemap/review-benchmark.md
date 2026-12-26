# Code map: `review-benchmark/`

Part of the [code map](../../CODEMAP.md), which holds the task-to-code index and cross-module paths.
Paths omit `src/main/java/com/jinloes/prpilot/` and equivalent test roots where the module context
makes them unambiguous; other paths are relative to the module directory.

Developer-only CLIs: `./gradlew :review-benchmark:reviewBenchmark` measures PR Pilot's recall
against a reference reviewer's GitHub review comments, `reviewBench` (driven by `scripts/reviewbench.mjs`)
produces findings for ReviewBench's judge, `providerCanary` verifies live CLI/SDK protocol and
schema contracts in seconds, and `stageEval` replays frozen primary-pass drafts through downstream
pipeline stages. It is not shipped with either host.

- `benchmark/ReviewBenchmark.java` - Entry point and per-PR orchestration.
- `benchmark/BenchmarkOptions.java` - Argument parsing (including repeatable `--guidance-glob`),
  defaults, and usage.
- `benchmark/PrRef.java` - `owner/repo#N` and PR-URL parsing, plus the optional per-PR `base=<sha>`
  override in the PRs file.
- `benchmark/BaseHistory.java` - Paginated GraphQL read of the PR base branch's force-push tips.
- `benchmark/ReferenceComments.java` - Paginated review-comment fetch, reviewer-login filtering, and
  first-reviewed-commit baseline.
- `benchmark/LocalCheckout.java` - Worktree at the reviewed commit and a locally rendered diff,
  bounded at the review limit or, for `--chunked`, the validation limit; `reviewBase` picks the
  candidate base with the smallest diff (tests: `LocalCheckoutTest`, `LocalCheckoutReviewBaseTest`).
- `benchmark/Finding.java` - One finding from either reviewer: file, line, body and, when validation
  dropped it, the reason.
- `benchmark/FindingMatcher.java` - Same-file/nearby-line candidate pairing and one-to-one
  assignment.
- `benchmark/LlmJudge.java` - Model judge prompt and JSON verdict parsing for candidate pairs.
- `benchmark/BenchmarkReport.java` - Totals (including complete-diff recall), dropped-by-validation
  findings with near-miss marking and the validator's reason, and Markdown/JSON report rendering.
- `benchmark/RepeatSummary.java` - Per-run recall spread and per-PR matched counts for `--repeat`.
- `benchmark/ReviewBenchRunner.java` - ReviewBench entry point (`:review-benchmark:reviewBench`):
  reviews each corpus PR per round and writes judge-ready findings, resuming past existing files.
- `benchmark/ReviewBenchOptions.java` - ReviewBench runner arguments, `--only`/`--limit` selection,
  and usage.
- `benchmark/ReviewBenchTask.java` - Corpus entry loading and validation, golden-file key, and
  mirror URL.
- `benchmark/ReviewBenchCheckout.java` - Cached partial clone of a `review-bench` mirror,
  fetch-by-SHA with upstream fallback, and the head worktree and diff.
- `benchmark/ReviewBenchFindings.java` - Conversion of line comments to ReviewBench's judging input
  format.
- `benchmark/ReviewBenchDiagnostics.java` - Per-review stage lines and critique-dropped findings,
  written to `<run>/diagnostics/` for the report.
- `benchmark/ProviderCanary.java` - Fast live CLI/SDK contract canary (`:review-benchmark:providerCanary`):
  binary preflight, live `Source.ACCOUNT` Copilot/Antigravity model discovery, temporary checkout
  setup, and anchored `ReviewResult` validation (`ProviderCanaryTest`).
- `benchmark/PromptTrial.java` - Single-snapshot review worker, matching and rule attribution.
  `scripts/compare-prompts.mjs` compiles isolated engines and runs mutations and providers; `prompt-cases.mjs`
  supplies synthetic pairs (including catch narrowing, shared prompts, routing, reason coverage, grounded advice, permissions and
  link binding in `full`) and `prompt-score.mjs` renders paired metrics and warnings.
- `review/ContractTrial.java` - Benchmark-only worker in the engine package for direct access to
  production prompt builders. `scripts/prompt-contracts.mjs` loads revision-specific webview
  actions, selects cases, pairs trials and optionally captures local responses;
  `prompt-contract-cases.mjs` holds fixtures, controls and categorized graders.
- `benchmark/BehavioralRuleCases.java` - Matched positive, cross-file and negative controls
  for the behavioral rules, with exact finding locations.
- `benchmark/StageEvalRunner.java` and `src/main/resources/stage-eval/cases.json` - Stage-isolated
  golden evaluation harness (`:review-benchmark:stageEval`), supporting deterministic recorded
  replay (run in `StageEvalRunnerTest`) and `--live` single-turn downstream critique/rule/hygiene
  evaluation over frozen primary drafts.
- Tests mirror each class; `LocalCheckoutTest` and `ReviewBenchCheckoutTest` use real git in temp
  directories.
