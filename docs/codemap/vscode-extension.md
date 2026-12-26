# Code map: `vscode-extension/`

Part of the [code map](../../CODEMAP.md), which holds the task-to-code index and cross-module paths.
Paths are relative to `vscode-extension/`.

VS Code host integration. All GitHub and review generation routes through the Java sidecar.

- `src/extension.ts` - Activation, commands, webview bridge switch (`setupMessageBridge`), and host
  lifecycle.
- `src/prHandlers.ts` and `reviewHandlers.ts` - Bridge handlers for PR
  selection/refresh/instructions/deep review, and for review generation/drafts/submission/chat.
- `src/deepReview.ts` - `DeepReviewFlow`: the paused IntelliJ-assisted preparation and one-time
  Continue correlation. Tests: `deepReview.test.ts`.
- `src/bridgeValidation.ts` - Accepted webview message types, protocol version and payload limits
  (mirrors `BridgeMessageValidator.java`). Tests: `bridgeValidation.test.ts`.
- `src/prDiffFallback.ts` - Resolves the selected worktree and requests the shared local PR diff
  when the remote diff exceeds GitHub's limit.
  `extensionTypes.ts` holds shared state types.
- `src/worktree.ts` - Worktree lifecycle (`resolveWorkingDir`/`clearWorktree`).
- `src/openFile.ts` - Workspace-first header navigation and result-token checks for finding lines.
  `src/extension.ts` opens the bounded Git-blob response in a read-only commit preview.
  Tests: `openFile.test.ts`, `hostHandlers.test.ts`.
- `src/notificationPoller.ts` - `PRNotificationPoller`.
- `src/copilotModel.ts` - `selectCopilotModel` command.
- `src/draftRecovery.ts` - Token-free `globalState` snapshots used until GitHub confirms a draft
  save.
- `src/pendingDraftIndex.ts` - Token-free `globalState` index of pull requests with saved GitHub
  review drafts (`hasReviewDraft` badges and notification suppression). Tests:
  `pendingDraftIndex.test.ts`, `hostDraftIndex.test.ts`.
- `src/sidecar.ts` - Re-export facade for the mandatory JSON-RPC client (`SidecarClient`).
- `src/sidecarGitHubClient.ts` and `sidecarReviewClient.ts` - Client methods per engine.
- `src/sidecarTransport.ts` - Process lifecycle, recovery, and notification dispatch.
- `src/sidecarProtocol.ts`, `sidecarTypes.ts`, `sidecarFraming.ts`, `sidecarJar.ts` - Capability
  declarations and parsers, DTOs, framing, and JAR resolution.
- `src/models.ts` - Host-neutral PR/review view models.
- `src/claude.ts` - Shared `ChatMessage` host type (CLI binary/auth probing lives in `review-engine`
  behind `reviews/probeProviderSetup`).
- `src/copilot.ts` - Copilot model-list caching (`reviews/listCopilotModels`) and reasoning-effort
  normalization.
- `src/antigravity.ts` - Antigravity model-list caching (`reviews/listAntigravityModels`) and
  built-in fallback options (`antigravity.test.ts`).
- `src/codeIntelligence.ts` - Host-neutral read-only lookup tools (path confinement, symbol
  location, bounded formatting) over a `CodeIntelligenceBackend`. `codeIntelligenceServer.ts`
  serves them as a per-request loopback MCP server (`withCodeIntelligenceServer`), and
  `codeIntelligenceVscode.ts` answers them through VS Code's language-service commands. Tests:
  `codeIntelligence.test.ts`, `codeIntelligenceServer.test.ts`.
- `src/providerSetup.ts` - Maps `reviews/probeProviderSetup` results into `ProviderReadiness` and
  constructs `gh auth login` commands (`--hostname` for GitHub Enterprise) for onboarding. Tests:
  `providerSetup.test.ts`, `providerPreflight.test.ts`.
- `src/settings.ts` and `settingsView.ts` - Settings controller, and the settings state, model
  options, and pure normalization/validation helpers. `settingsViewHtml.ts` renders the webview
  document from `settingsViewStyles.ts` and the inline script that `settingsViewScript.ts`
  assembles from `settingsViewScriptHelpers.ts` (state, rendering, validation) and
  `settingsViewScriptEvents.ts` (event wiring and host messages). Tests: `settingsView.test.ts`,
  `settingsViewScript.test.ts`, `settingsViewSecondReviewer.test.ts`.
- `src/reviewGuidanceProfiles.ts` - Guidance-profile validation and resolution.
- `src/repositoryInstructions.ts` - Remembered per-repository review instructions
  (`pr-pilot.repositoryReviewInstructions`): key normalization, limits, settings-view update
  validation, and composition into `customInstructions`.
- `src/operationCorrelation.ts` - Async selection/generation/chat invalidation.
- `src/notifications.ts` - Notification labeling, deduplication, and merge rules.
- `src/hostTheme.ts` - Theme classification.
- `src/userFacingError.ts` - User-actionable error mapping, including step-specific timeouts; logs each
  raw cause.
- `src/log.ts` - Redacting log sink behind the "PR Pilot" output channel; sidecar stderr and raw
  error causes. Tests: `log.test.ts`.
- `src/workspace.ts` - Workspace and development-target resolution.
- `src/webviewAssets.ts` - Packaged assets with development fallback. `webviewHtml.ts` rewrites asset
  URLs and adds the nonce and content security policy to the page.
- `src/authError.ts` - Classifies startup and refresh failures for the setup screen.
- `src/draftState.ts` - `hasStaleCommits`: whether a saved draft predates the current head.
- `shared/user-facing-errors.yaml` - Shared host error templates.
- `scripts/package-vsix.mjs` - Builds the webview, sidecar and extension, stages both and runs the
  pinned `vsce` (`package:vsix`).
- `scripts/stage-webview.mjs` - Packages the built shared webview.
- `scripts/stage-sidecar.mjs` - Packages the sidecar JAR.
- `scripts/smoke-sidecar.mjs` - Verifies initialize protocol and capabilities.
- `scripts/run-unit-tests.mjs` - Compiles and runs `test/*.test.ts` plus every root
  `scripts/*.test.mjs` (`test:unit`).
- `scripts/run-coverage.mjs` - Runs the unit tests under c8 and writes `coverage/lcov.info` with
  repository-relative paths for diff-cover (`test:coverage`).
- `.vscode-test.mjs`, `integration-test/smoke.test.js` - Extension-host smoke test
  (`test:integration`) on the minimum supported VS Code: activation, contributed command
  registration, opening the main UI, and the staged sidecar's required capabilities.
- `test/wireCatalog.test.ts` - Enforces engine declarations against the TypeScript client.
- `test/hostHandlers.test.ts` (with `test/hostHandlersSupport.ts`) - Runs the compiled
  `extension.ts` bridge handlers with VS Code, the
  providers, and the sidecar replaced (PR-list payload fields and `cancelChat`).
- `test/sidecar.test.ts` - `SidecarClient` JAR resolution, lifecycle, and recovery;
  `sidecarContext.test.ts` covers context and worktree reads. Both drive the fake sidecar process
  in `test/sidecarHarness.ts`. `sidecarFraming.test.ts` and `sidecarProtocol.test.ts` cover framing
  and result parsers.
- Other tests in `test/` mirror extension helpers and host behavior.
