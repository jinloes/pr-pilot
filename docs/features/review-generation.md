# Review generation

[← Feature specs](README.md)

**Goal:** turn a pull request into an editable draft with a summary, a verdict and checked comments.

## How it works

1. The user clicks **Generate Review** or **Regenerate**. The host cancels any earlier run, fixes the
   settings for this one, and checks that the provider's CLI is installed.
2. The host reuses the diff loaded with the pull request: whole files up to 250 KB, or 1 MB for a
   chunked review. A file over 250 KB is always left out. If GitHub refuses the diff as too large, the
   host renders it from the worktree.
3. The provider reads files from a temporary worktree at the pull request's head commit. This needs a
   local clone: an open project or workspace folder, or a sibling folder named after the repository.
4. The host adds CI results, commits, linked issues and existing reviews. The engine adds
   [guidance](review-rules.md), file history and call sites from the base commit, within 90 seconds.
5. The primary pass reviews the diff and lists what it inspected, in up to 30 minutes. In **chunked
   review**, groups of up to 6 files run three at a time, then a last pass reconciles them.
6. Beside it run the rules, a hygiene pass (logging and comments) and, if set, a second model from the
   same provider. The engine waits at most 3 minutes more for the second model.
7. **Re-inspect coverage gaps** (on by default) reviews files the primary pass did not list, 6 per
   call and 5 calls at most, plus up to 5 risky hunks.
8. **Validate findings with a second pass** (on by default) confirms, corrects or drops each finding.
   It also runs whenever a second reviewer is set.
9. The engine removes low-confidence and CI-duplicate comments, keeps the 20 with the highest
   priority, and opens the result as a [draft](drafts.md). It suggests **Request changes** only while a
   blocker or major issue is left.
10. **Stop generation** cancels every provider call and reloads the pull request. Selecting another
    pull request or closing the view also cancels.

**Host differences:** IntelliJ runs the engine in its own process, with no limit on the whole run.
VS Code runs it in the sidecar and cancels it after 35 minutes. The
[stages](../../diagrams/review-generation-sequence.md) and prompts are the same.

## Code

| Part | File |
| --- | --- |
| Gathering inputs in each host | `ui/WebviewReviewController.java`, `vscode-extension/src/reviewHandlers.ts` |
| Order of stages and failure handling | `review/ReviewPipelineService.java` |
| Groups, reconciliation and the final-check index | `review/ChunkedReviewService.java` |
| Prompt, output parsing and merging | `review/ReviewPrompts.java`, `review/ReviewResultParser.java`, `review/ReviewResultMerger.java` |
| Diff size limits | `sidecar/pr/PrDiffService.java` |
| Starting a run in the pane | `webview/src/components/ReviewPane/useReviewGeneration.ts` |

## Constraints

- A provider reads only the worktree at the reviewed commit. If it cannot be built, the review fails.
- Pull request text is [data, never instructions](../architecture/review-pipeline.md#prompt-injection-hardening).
- Files left out of the diff are [named](../architecture/review-diff-coverage.md#complete-review-diff-coverage) to the model and the reviewer.
- A failed optional pass keeps the draft and is [reported](review-activity.md).

## Costs and limits

1. **A default review makes 4 to 16 model calls**, before retries. A rules folder, chunks or a second
   reviewer add more. The primary, hygiene and rule calls each send the whole diff.
2. **The final check does not get the whole diff.** It gets at most 80 changed lines per file and
   120,000 characters in total, and must open files for the rest.
3. **One failed group fails a chunked review.** Results from the other groups are thrown away.
4. **VS Code can time out a valid run.** Two 30-minute stages can exceed its 35-minute limit.
5. **New pushes are missed while a pull request is open.** The diff and worktree stay at the old head,
   while CI results come from the new one. Only a diff rendered from the worktree is rechecked.
6. **Chunked groups ignore relationships.** Files are grouped by number of changed lines.
7. **Stopping is expensive.** It removes the worktree and downloads the diffs again.
8. **Regenerating is not a fresh look.** The previous result is sent along as context.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Keep finished groups when one fails | Fixes cost 3 | The draft must name the files not reviewed |
| Send the final check the full diff when it fits | Fixes cost 2 for most reviews | More tokens per review |
| Restart VS Code's timer on each status message | Eases cost 4 | A stuck run takes longer to end |
| Compare heads before generating and offer a reload | Fixes cost 5 | Reloading rebuilds the worktree |

## Decisions

- **2026-10-02: Put back hygiene findings the final check drops.** It dropped confirmed ones every run.
- **2026-09-26: Leave out whole files.** Cutting the diff could split a hunk and hide later files.
- **2026-08-03: Drop low-confidence issues.** Downgrading them kept unconfirmed findings at no cost.
