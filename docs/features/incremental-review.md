# Incremental review

[← Feature specs](README.md)

**Goal:** review only what changed since the user's last submitted review, or say why it could not.

## How it works

1. The [list](pr-discovery.md) shows **Updated since your review** when the user's latest submitted
   review is on an older commit. If there is no pending draft, the review pane then offers
   **Review changes since last review**.
2. The engine takes the commit of that review as the baseline. Approve, Comment and Request Changes
   all count. It must still be in the pull request's history, searched back up to 300 commits.
3. GitHub supplies the diff from the baseline to the current head. The usual 250 KB limit applies.
4. If the author merged the base branch in between, that diff also holds other people's changes. The
   engine downloads the pull request's own diff (up to 1 MB) and keeps only files and hunks in it.
5. The model gets the smaller diff and a note that earlier changes were already reviewed. All other
   stages match a [full review](review-generation.md).
6. The diff view and comment placement still use the whole pull request. A banner says
   **Reviewed only changes since your last review**, with the baseline commit.
7. The engine reviews the full pull request instead, and the banner says why, when:
   - there is no submitted review, no new commits, or nothing left to review;
   - the baseline is not in the history, as after a force-push or rebase;
   - GitHub cannot compare the commits, or says the comparison is too large;
   - the pull request's own diff cannot be loaded.
8. A sign-in, rate-limit or network failure while finding the baseline or comparing shows an error.

**Host differences:** both hosts use the same engine call and banner. In VS Code a finding can open the
reviewed version of its file, if the head has not moved since the pull request was opened. IntelliJ
turns this off for incremental reviews.

## Code

| Part | File |
| --- | --- |
| Finding the baseline | `sidecar/pr/PrReviewStatusService.java` |
| Comparing and falling back | `sidecar/pr/IncrementalDiffService.java` |
| Removing base-branch changes | `sidecar/pr/IncrementalDiffScope.java` |
| Scope note in the prompt | `review/ReviewPrompts.java` |
| Host requests | `ui/WebviewReviewController.java`, `vscode-extension/src/reviewHandlers.ts` |
| Button and banner | `webview/src/components/ReviewPane/ReviewPane.tsx`, `webview/src/components/ReviewPane/ReviewContent.tsx` |

## Constraints

- If the baseline cannot be trusted, review everything and give the reason.
- The list badge and the review must use the same baseline rule.
- Remove only what is proven to be outside the pull request. Files its diff may have left out stay in.
- This compares code. It does not check whether earlier discussions were resolved.
- Reason codes and message fields are in the
  [incremental review contract](../architecture/review-comments-context.md#incremental-review-since-the-last-submitted-review).

## Costs and limits

1. **Any submitted review moves the baseline.** A single comment submitted on GitHub counts as having
   reviewed everything before it.
2. **It is offered only before a draft exists.** With a pending draft, **Regenerate** reviews the whole
   pull request.
3. **Left-out files are not shown.** If the new changes exceed 250 KB, only the model is told which
   files are missing. The coverage banner describes the full pull request.
4. **A fallback is always a standard review**, even with chunked review selected.
5. **It downloads a diff the host may already have.** Each request makes a user lookup, one to three
   history queries, a comparison and a pull request diff.
6. **A push while the pull request is open mixes versions.** The comparison uses the new head, but the
   worktree and comment placement keep the old one. No warning is shown.
7. **The scope is not saved.** Reopening the draft no longer says it covers only some changes.
8. **No status means no button.** If the list's status lookup fails, the option does not appear.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Offer it with a pending draft and merge the findings | Fixes cost 2 | Needs a rule for old comments on changed lines |
| Show the comparison's left-out files in the banner | Fixes cost 3 | A new field in the result message |
| Let the user pick the baseline commit | Fixes cost 1 | A wrong choice hides unreviewed code |
| Reload the pull request when the head has moved | Fixes cost 6 | Rebuilds the worktree and downloads the diffs |

## Decisions

- **2026-10-30: Filter the comparison by the pull request's own diff.** After a base-branch merge, the
  model reviewed code the author did not write, and those findings could not be placed.
