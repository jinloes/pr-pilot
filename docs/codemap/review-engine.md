# Code map: `review-engine/`

Part of the [code map](../../CODEMAP.md), which holds the task-to-code index and cross-module paths.
Paths omit `src/main/java/com/jinloes/prpilot/` and equivalent test roots where the module context
makes them unambiguous; other paths are relative to the module directory.

Host-neutral provider invocation, prompt construction, review parsing, worktrees, and repository
guidance.

- `engine/ReviewEngineApi.java` - Complete review capability surface and JSON-RPC wire-name map.
- `engine/ReviewSessionService.java` and `engine/ReviewSessionWorkspaceSupport.java` - Provider
  dispatch, operation-scoped cancellation, and workspace/guideline/model-discovery helpers. Tests:
  `ReviewSessionServiceTest`, `ReviewSessionServiceAntigravityTest`,
  `ReviewSessionServiceHostCodeIntelligenceTest`.
- `review/ClaudeService.java` - Claude CLI execution (`--system-prompt` replacement with explicit
  turn budget), tool-use status, and process lifecycle. Tests: `ClaudeServiceTest`,
  `HybridHarnessContractTest`.
- `review/ClaudeStreamParser.java` - Stateless parser for the CLI's `stream-json` output: final
  review text, the error subtype and session ID that drive `--resume`, and status/chunk callbacks
  replayed from the output file once the process exits. Tests: `ClaudeStreamParserTest`.
- `review/AntigravityService.java` - Antigravity CLI (`agy`) headless `stream-json` execution,
  live NDJSON stdout streaming, scoped isolated-workspace reuse (`openWorkspaceScope`), bounded
  subprocess concurrency, and cancellation. Tests: `AntigravityServiceTest` and
  `AntigravityServiceRuntimeTest`, sharing `AntigravityServiceTestSupport`.
- `review/AntigravityIsolatedWorkspace.java` - Zero-trust temp workspace around an untrusted PR
  worktree: empty `.git/` boundary marker, restricted `pr-pilot-reviewer` agent with non-interactive
  tool-discipline `# System Prompt`, `--settings` permission rules, and safe top-level links/Windows
  junctions excluding repo-local agent/hook directories. Tests: `AntigravityIsolatedWorkspaceTest`.
- `review/AntigravityStreamParser.java` - Stateless parser for `agy` NDJSON events, live review/chat
  stream handling, status deduplication, isolated-workspace path relativization, and per-call
  `Usage` token/turn metrics. Tests: `AntigravityStreamParserTest`.
- `review/PromptResources.java` and `src/main/resources/review-prompts/` - UTF-8 loader (normalizing
  CRLF) for the packaged Markdown prompt templates and checklists, plus deterministic SHA-256
  derivation for `ReviewPrompts.PROMPT_VERSION`. Tests: `PromptResourcesTest`.
- `review/ReviewPrompts.java` - First-pass review prompt assembly, hash-derived `PROMPT_VERSION`,
  and the shared section builders (PR metadata, annotated diff, context and semantic sections,
  untrusted-content escaping and truncation) that every stage prompt reuses. Tests:
  `ReviewPromptsTest`, `ReviewPromptsSecurityTest`, `ReviewPromptsScopeTest`, and
  `ReviewPromptsRecallAndHistoryTest`, sharing `ReviewPromptsTestSupport`.
- `review/ReviewInstructions.java` and `ReviewOutputContract.java` - First-pass instruction text
  (preamble with claim checks, bug-hunt and security checklists, Pass A/B, recall variant) and the
  JSON response contract appended by every finding-emitting stage. The bug-hunt checklist challenges
  restrictive guards against current producer/domain contracts, not parseability or copied tests;
  ordinary/recall propagation and evidence/tool limits are covered by `ReviewPromptsTest`.
  `ReviewReusePolicyPromptsTest` covers policy-ownership counterarguments across Pass A, the
  built-in `helper-reuse` rule, critique, and the shared output example.
  `ReviewDownstreamContextPromptsTest` covers transitive identity/result-completeness checks,
  permitted external contract evidence, chunked propagation, and critique re-verification.
- `review/ReviewHygienePrompts.java`, `ReviewRulePrompts.java`, and `ReviewCritiquePrompts.java` -
  Recall-mode hygiene pass, review-rule selection (with mechanical `<diff_signals>`) and single/batched
  rule review, and self-critique (with reviewer corroboration, and opt-in drop reasons) prompts.
  Tests: `ReviewRulePromptsTest`, `ReviewCritiquePromptsTest`,
  `ReviewCritiquePromptsDropReasonsTest`; hygiene coverage lives in
  `ReviewPromptsRecallAndHistoryTest`.
- `review/ReviewChatPrompts.java` - PR chat prompt from a `ChatContext`: section budgets, diff file
  priority, workspace guidance, and the recorded history question. Tests: `ReviewChatPromptsTest`.
- `review/DiffFiles.java` - Splits a unified diff into per-file sections with line counts; shared by
  chat and chunked review. Tests: `DiffFilesTest`.
- `review/DiffLineAnnotator.java` - New-side line-number annotation of unified diffs for prompts.
  Tests: `DiffLineAnnotatorTest`.
- `review/ReviewResultParser.java` - Review JSON parsing, comment repair, and category validation
  including compatibility findings, plus the critique's optional dropped-finding reasons. Tests:
  `ReviewResultParserTest`, `ReviewResultParserDroppedReasonsTest`.
- `review/CopilotService.java` - Copilot SDK execution with the same review API and scoped
  `RuntimeClient` reuse across multi-stage reviews. Tests: `CopilotServiceTest`,
  `CopilotServiceClientScopeTest`, `CopilotServiceCancellationTest`, and
  `CopilotServiceHostCodeIntelligenceTest`, sharing `CopilotServiceTestSupport`.
- `review/CopilotSdkRuntime.java` - Seam over the official Copilot Java SDK: client and session
  requests, the runtime interfaces tests fake, per-session MCP servers, and the deny-by-default
  permission handler. Tests: `CopilotSdkRuntimeTest`.
- `review/CopilotMcpConfig.java` - Loads MCP servers only from the user's trusted Copilot config
  directory, never from the reviewed checkout. Tests: `CopilotMcpConfigTest`.
- `review/HostCodeIntelligence.java` - Validated loopback endpoint of a host's code-intelligence
  MCP server and its Copilot MCP config. Tests: `HostCodeIntelligenceTest`; request plumbing in
  `engine/ReviewSessionServiceHostCodeIntelligenceTest`.
- `review/PromptCompleter.java` - One-shot provider-neutral prompt completion used by development
  tools such as the recall benchmark.
- `review/ChunkedReviewService.java` - Shared diff batching, contract-index generation, and
  mandatory global reconciliation.
- `review/ReviewPipelineService.java` - Shared primary/chunked orchestration, leaving regenerated
  protobuf code out of the reviewed diff, base-commit context enrichment, optional parallel
  provider-matched second reviewer, bounded supervision, the review-rules pass,
  the recall-mode hygiene pass, recall-candidate critique, opt-in dropped-finding statuses,
  cancellation checkpoints, fallback behavior, final CI suppression, and the final comment cap.
  Tests: `ReviewPipelineServiceTest`, `ReviewPipelineRecallTest`,
  `ReviewPipelineSecondReviewerTest`, `ReviewPipelineSecondReviewerProviderTest`,
  `ReviewPipelineRulesAndHygieneTest`, `ReviewPipelineConcurrencyTest`,
  `ReviewPipelineBaseCommitTest`, and `ReviewPipelineAuthorityTest`, sharing
  `ReviewPipelineTestSupport`.
- `review/ReviewProviderExecutor.java` - Provider seam that the pipeline and `ReviewRulesPass`
  drive (first pass, later-stage prompt completions, cooperative cancellation), with Claude,
  Copilot, and Antigravity adapters.
- `review/ReviewStageReplay.java` - Replays frozen primary-pass JSON into `ReviewPipelineService`
  either deterministically from recorded stage fixtures or with live downstream stages for
  `review-benchmark`'s `stageEval` harness (`ReviewStageReplayTest`). `measureReview` instruments
  recorded or live primary and downstream calls for paired trials.
- `review/ReviewPipelineFindings.java` - Post-validation bookkeeping: caps non-`"issue"` hygiene
  suggestions (`capHygieneSuggestions`), restores the hygiene and rule findings validation dropped,
  reports dropped findings and why when asked, and strips reviewer labels no candidate earned from
  rule findings. Tests: `ReviewPipelineFindingsTest`, `HybridHarnessContractTest`.
- `review/BaseCommitContext.java` - Trusted guidance files (configured globs, then defaults),
  changed-file commit history and textual call sites read only from the PR base commit's git
  objects, plus each changed `.proto` schema's delta against the diff's old side (merge base or
  incremental baseline) and its stale committed generated code; time-bounded and fail-open. Tests:
  `BaseCommitContextTest`, `BaseCommitContextCallSitesTest`, and `BaseCommitContextSchemaTest`,
  sharing `BaseCommitContextTestSupport`.
- `review/ProtoSchemaChanges.java`, `ProtoSchemaDelta.java`, `ProtoSchema.java`, and
  `UnifiedPatch.java` - The `<proto_schema_changes>` section: strict application of each changed
  schema's hunks to its old-side version, a proto2/proto3/editions parser, and Buf-style rule IDs
  with impact tags. Tests: `ProtoSchemaChangesTest`, `ProtoSchemaDeltaTest` plus
  `ProtoSchemaDelta{Type,Field,Declaration}Test` (shared `ProtoSchemaDeltaTestSupport`),
  `ProtoSchemaTest`, `UnifiedPatchTest`.
- `review/GeneratedProtoCode.java` - Recognizes protoc-generated files in a diff, leaves the
  regenerated ones out of the reviewed diff, and lists them for `<generated_code>`. Tests:
  `GeneratedProtoCodeTest`.
- `review/LanguageChecklists.java` - Per-language Pass B checks (Java, Kotlin, JS/TS, Python, Go,
  Rust, C#, C/C++, Shell) added only for languages in the diff. Tests: `LanguageChecklistsTest`.
- `review/TriggeredChecklists.java` - Change-specific Pass B checks (CI workflows, dependency
  manifests, container images, schema migrations, protobuf schemas and tooling config, protobuf and
  gRPC code, LLM integrations, test changes) added only when a changed path or added line matches.
  Tests: `TriggeredChecklistsTest` and `TriggeredChecklistsLlmTest`, sharing
  `TriggeredChecklistsTestSupport`.
- `review/LocalReviewRules.java` - Bounded loader for the reviewer's `reviewRulesDirectory`:
  structured YAML rules (name, description, trigger, prompt) and always-selected unstructured files,
  merged with the built-in rules in `src/main/resources/review-rules/` (a folder rule with the same
  name overrides a built-in one). Tests: `LocalReviewRulesTest`.
- `review/ReviewRulesPass.java` - Trigger selection call plus bounded read-only agent batches over
  selected rules (`MAX_STRUCTURED_RULES_PER_BATCH = 3` for structured rules, 1 per unstructured
  rule, 3 concurrent batches, 25-rule cap, 12-minute deadline); findings get a ` (rule: <name>)`
  rationale suffix. Tests: `ReviewRulesPassTest`, `ReviewRulesPassBatchingTest`; pipeline wiring in
  `ReviewPipelineServiceTest` and `ReviewPipelineRulesAndHygieneTest`.
- `review/ChangedSymbols.java` - Extracts the existing declarations a diff changes (removed-line
  declarations, then hunk-header context) for the call-site search; a changed `.proto` element also
  carries the names generated code gives it. Tests: `ChangedSymbolsTest`.
- `review/ChangedEnumVariants.java` - Extracts newly added enum, string-union, and sealed-hierarchy
  variants so `BaseCommitContext` can surface `switch`/`when`/`match` dispatch sites in unchanged
  files even when general type references exceed `MAX_LISTED_REFERENCES`. Tests:
  `ChangedEnumVariantsTest`, `BaseCommitContextCallSitesTest`.
- `review/ChangedLogStatements.java` - Mechanically extracts the production log statements a diff
  adds or edits (multi-line calls included) into the hygiene pass's `<changed_log_statements>`
  inventory. Tests: `ChangedLogStatementsTest`.
- `review/WeakenedTests.java` - Mechanically extracts newly skipped tests and removed assertions
  without replacement assertions on test files into `<weakened_tests>` for primary and critique
  prompts. Tests: `WeakenedTestsTest`.
- `review/InspectionManifest.java`, `ReviewPassParser.java`, `ReviewPassResult.java`,
  `InspectionLedger.java`, and `EvidenceRef.java` - Stable changed targets plus validated
  inspection/evidence accounting, carried with each pass's review.
- `review/ReviewCoverageAnalyzer.java`, `CoverageGap.java`, `ReviewSupervisorPrompts.java`, and
  `FollowUpDirective.java` - High-risk hunk and uncovered-file gap detection, hunk follow-up
  selection, and batched whole-file re-review directives.
- `review/ReviewAnchorValidator.java` and `ReviewResultMerger.java` - Changed-line filtering,
  baseline/follow-up/second-reviewer deduplication, low-confidence candidate removal, and the final
  cap.
- `review/FindingSimilarity.java` - Cross-pass detection of reworded duplicate findings nearby,
  used by the merger, attribution collapse, and hygiene restore. Tests: `FindingSimilarityTest`,
  `ReviewResultMergerTest`.
- `review/ReviewerAttribution.java` - Second-reviewer near-duplicate collapse and reviewer `sources`
  re-attachment after critique. Tests: `ReviewerAttributionTest`,
  `ReviewPipelineSecondReviewerTest`, `ReviewPipelineFindingsTest`.
- `review/ReviewSuggestionGuard.java` - Final pipeline step that clears unsafe `suggestedChange`
  values against the anchored new-side line (`InspectionManifest.newSideLineText`). Tests:
  `ReviewSuggestionGuardTest`, `ReviewPipelineServiceTest`.
- `review/CiFindingSuppressor.java` - Drops comments that repeat a CI annotation within two lines and
  60% word overlap. Tests: `CiFindingSuppressorTest`.
- `review/ReviewOutcomeLog.java` - Appends kept, edited, deleted and added comment outcomes to the
  local `review-outcomes.jsonl`, without comment text or paths. Tests: `ReviewOutcomeLogTest`.
- `review/ReviewedBlobReader.java` - Reads one file's committed text at the reviewed commit for
  opening a finding in the editor. Tests: `ReviewedBlobReaderTest`.
- `review/CancellationToken.java` - Shared cancellation state.
- `review/BoundedProcessRunner.java` - Bounded subprocess lifecycle and output draining;
  opt-in owned-tree termination/waiting and separate stderr rejection for inventory launches.
- `review/SourceInventoryFiles.java` - Secure no-follow full-leaf enumeration and bounded
  source/Git-object hashing; unavailable secure traversal blocks.
- `review/SourceInventoryClient.java` - Explicit trusted `Launch`, public
  `collect(root, expectedHead)` parent launcher and `--worker`/`--capture-settings` main; fixed
  ijctl transport, strict v2 native/worker envelopes, physical identity and settings fingerprints,
  independent physical/model reconciliation and repeated Git/source hashing. Not exposed over engine
  RPC or connected to review generation.
- `:review-engine:sourceInventoryWorkerJar` - Minimal plain runnable Jar at
  `review-engine/build/libs/pr-pilot-source-inventory-worker.jar`; inventory/runner plus Jackson
  only. Client and actual SDK-wrapper tests depend on this packaged artifact, not a worker test
  classpath.
- `review/SemanticRuntime.java` - Owner-controlled schema-1 launch configuration, Node/ijctl
  version enforcement, classloader-resource digest verification and owned worker extraction.
  `SemanticRuntimeTest` exercises open/close, forked settings, unsupported macOS JDK21,
  ordinary JAR and physically nested resource streams; actual installed Boot loading is separate.
- `review/SemanticReviewService.java`, `IjctlClient.java`, `SemanticSkillBundle.java`,
  `SemanticWorktreeStore.java`, and `src/main/resources/semantic-skills/` - IntelliJ-assisted review
  execution, native queries, pinned instructions and retained worktrees; see the
  [semantic-review map](semantic-review.md).
- `review/CopilotModelDiscovery.java` - Copilot model discovery from the live session model
  catalog (global `models.list`, then help-config fallbacks), cached with refresh-on-open. Tests:
  `CopilotModelDiscoveryTest`, `CopilotModelDiscoverySessionCatalogTest`.
- `review/AntigravityModelDiscovery.java` - Antigravity model discovery from `agy models` (ANSI
  stripping, `ACCOUNT` cache with refresh-on-open, built-in fallback slugs). Tests:
  `AntigravityModelDiscoveryTest`.
- `review/GitWorktreeService.java` - Temporary PR-head worktree lifecycle.
- `review/RepoGuidelinesReader.java` - Bounded repository-guidance discovery.
- `review/BinaryLocator.java` - Provider binary-path probing.
- `review/ProviderSetupProbe.java` - Bounded provider authentication readiness for onboarding.
- `review/stream/` - Jackson DTOs for Claude stream-json events.
- Tests: `review-engine/src/test/java/com/jinloes/prpilot/`.
