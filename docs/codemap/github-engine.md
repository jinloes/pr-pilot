# Code map: `github-engine/`

Part of the [code map](../../CODEMAP.md), which holds the task-to-code index and cross-module paths.
Paths omit `src/main/java/com/jinloes/prpilot/` and equivalent test roots where the module context
makes them unambiguous; other paths are relative to the module directory.

Host-neutral GitHub, repository detection, PR context, and draft-review behavior. IDE hosts never
receive GitHub tokens.

- `engine/GitHubEngineApi.java` - Complete GitHub capability surface and JSON-RPC wire-name map.
- `engine/GitHubEngine.java` - Composition root delegating to GitHub services.
- `sidecar/github/GitHubAuthService.java` - `gh` and GitHub API authentication checks, and the
  `gh auth token` resolver (`ProcessTokenResolver`) every service uses.
- `sidecar/github/GitHubApiBase.java` - Validated GitHub.com/GHES REST and GraphQL endpoints.
- `sidecar/github/GitHubHttpClient.java` - Shared authenticated GET/POST transport with the default
  retry policy and optional single-attempt deadlines.
- `sidecar/github/GitHubApiClient.java` - Path-relative GET seam over that transport, replaced in tests.
- `sidecar/github/GitHubSession.java` - Resolved REST base URL and token for one call, or the
  failure.
- `sidecar/github/GitHubResponse.java` - Status, body, and safe headers; classifies authentication,
  SSO, rate-limit, network, and TLS failures.
- `sidecar/github/GitHubFailure.java` - Shared failure statuses and user-safe messages.
- `sidecar/github/CheckAuthResult.java` - Stable authentication diagnosis.
- `sidecar/pr/PrSearchQueryService.java` - Normalized PR search construction.
- `sidecar/pr/PrListService.java` - Authenticated PR search, truncation, and bounded freshness
  enrichment.
- `sidecar/pr/PrReviewStatusService.java` - Viewer lookup plus one GraphQL freshness query for at
  most 50 list results, and the incremental-review baseline (`reviewBaseline`).
- `sidecar/pr/PrDetailService.java` - PR metadata and worktree-head lookup.
- `sidecar/pr/IncrementalDiffService.java` - Diff of commits since the viewer's last submitted
  review (`prs/getIncrementalDiff`), using `PrReviewStatusService.reviewBaseline` and
  `PrDiffService.compare`, with typed full-review fallback reasons.
- `sidecar/pr/IncrementalDiffScope.java` - Restricts the incremental compare diff to files and hunks
  the PR diff contains, so base-branch changes from a merge are not reviewed.
- `sidecar/pr/PrDiffService.java` - Whole-file, UTF-8-safe review/validation diff bounding
  (smallest-first, 250 KB per file, coverage trailer) and HTTP 406 as `diff_too_large`.
- `sidecar/pr/LocalPrDiff.java` - Bounded merge-base-to-head Git fallback for an exact PR worktree.
- `sidecar/pr/DraftReviewService.java` - Pending-review lookup and decoding.
- `sidecar/pr/DraftReviewCodec.java` - PR Pilot review metadata encoding/decoding, and
  `visibleBody`, which strips hidden metadata from a pending body before publishing.
- `sidecar/pr/DraftReviewMutationService.java` - Save, submit, and delete orchestration; `submit`
  reads the pending review and publishes the reviewer's text plus its visible sections
  (`composeSubmitBody`).
- Draft mutation tests are split by area into `sidecar/pr/DraftReviewMutationService<Area>Test`
  files (`SaveLifecycle`, `SaveCommit`, `SaveFallback`, `SaveSuggestedChange`, `SubmitBody`, `SubmitBasics`,
  `DeleteValidation`, `HttpRetry`) sharing `DraftReviewMutationServiceTestSupport`;
  `DraftReviewMutationServiceSubmitBodyTest` pins the fallback bodies mirrored in `publishBody.ts`.
- `sidecar/pr/PrSupplementalService.java` - Raw search, starred repositories, and prompt context,
  including `[resolved]`/`[outdated]` thread-state tagging of existing review comments.
- `sidecar/pr/CheckRunService.java` - CI check runs, annotations, and the commit-status fallback for
  a head commit.
- `sidecar/pr/PrCommitsService.java` - Commit messages and the closing issue numbers in them.
- `sidecar/pr/LinkedIssueService.java` - Up to three same-repository issues the PR closes.
- `sidecar/pr/PromptContext.java` - The owner/repository check every PR service uses
  (`PullRequestIdentityTest`), plus SHA validation and text bounds for the prompt-context services.
- `sidecar/pr/*Result.java` and DTOs (`PullRequestSummary`, `PrDetail`, `CheckRunSummary`,
  `CheckAnnotation`) - Token-free engine outcomes.
- `sidecar/repo/RepoDetector.java` - Repository detection orchestration.
- `sidecar/repo/DetectResult.java`, `DetectStatus.java`, and `RepositoryId.java` - Typed detection
  outcomes.
- `sidecar/repo/GitDirectoryResolver.java` - Git directory resolution from `.git` or its `gitdir:`
  file.
- `sidecar/repo/GitConfigOriginReader.java` - Origin URL reading, following a linked checkout's
  `commondir`.
- `sidecar/repo/RemoteUrlParser.java` - HTTPS/SSH/SCP owner/repository parsing.
- `sidecar/repo/RepoFingerprint.java` and `RepoProfileResult.java` - Languages and build tools, from
  marker files in the top directory (`repo/getProfile`).
- Tests: `github-engine/src/test/java/com/jinloes/prpilot/sidecar/`, mirroring service packages.
