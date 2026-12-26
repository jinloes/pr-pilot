# Draft reviews

[← Feature specs](README.md)

**Goal:** edit a generated review safely, keep it on GitHub as a pending review, and publish it.

## How it works

1. A generated review is saved to GitHub as a pending review as soon as it finishes.
2. The reviewer edits or deletes comments, or clicks a line number to add one. Deleted lines have no
   button. Changes save 30 seconds after the last edit, when the panel is hidden, or with **Save now**.
3. The host first stores a local recovery copy, and removes it once GitHub confirms the change.
4. The host sends the commit whose diff was on screen, and the engine saves the draft on it. If only the
   summary changed, it updates the text. If a comment or that commit changed, it deletes the review and
   creates a new one. GitHub marks a comment as outdated when newer commits changed its line.
5. If GitHub rejects a position, every comment goes into the review text instead of onto a line.
6. Opening a PR restores the local copy, or else the pending review from GitHub. Hidden data in its
   text restores severity, rationale and suggestions. Without it, the page warns and offers
   **Re-anchor from current diff**. If loading fails, the page offers a reload, never a new review.
7. A comment that is not on a diff line moves up to 3 lines, or is listed under **Unanchored comments**
   and published in the review text. A GitHub comment on a whole file is listed there too, and
   published with its file name.
8. **Submit review…** preselects the suggested verdict and starts the text with "Left N comments." The
   reviewer picks Approve, Comment or Request changes and confirms any open trust risks. Unsaved edits
   are saved first. If publishing fails, the verdict and text are kept.

| Host difference | IntelliJ | VS Code |
| --- | --- | --- |
| Recovery copy, up to 20 PRs | IDE settings | Extension global state |
| "Older commit" warning | Only for drafts saved on this computer | For any draft, from the commit on GitHub |
| Pending review on a merged PR | Deleted from GitHub when opened | Left on GitHub |

## Code

| Part | File |
| --- | --- |
| Autosave | `webview/src/components/ReviewPane/useReviewAutosave.ts` |
| Publish dialog | `webview/src/components/ReviewPane/ReviewFooter.tsx` |
| Line matching | `webview/src/lib/validateComments.ts` |
| GitHub writes and hidden data | `DraftReviewMutationService.java`, `DraftReviewCodec.java` |
| Save and load in IntelliJ | `WebviewReviewController.java`, `WebviewPrSelectionController.java` |
| Save and load in VS Code | `vscode-extension/src/reviewHandlers.ts`, `vscode-extension/src/prHandlers.ts` |
| Recovery copies | `DraftRecoveryStore.java`, `vscode-extension/src/draftRecovery.ts` |

## Constraints

- Nothing is published until the reviewer confirms the verdict and text, and never twice. See
  [the submission lock](../architecture/github-drafts-worktrees.md#review-submission-uses-a-synchronous-webview-lock).
- The recovery copy is written before GitHub changes, and never contains a token.
- Saves, submits and deletes run in order. A late reply must not change another PR's draft.
- A comment that cannot be placed must still reach the author. No line is better than a wrong line.

## Costs and limits

1. **Changing one comment replaces the whole GitHub draft**, with at least three requests. If creating
   the new one fails, only the local copy is left.
2. **One bad position moves every comment into the review text.** Autosave does not announce it.
3. **New commits are not noticed while a PR is open.** The draft stays on the commit that was shown, and
   the "older commit" warning appears only after reopening the PR.
4. **The last save wins** when two windows edit one draft, and a local copy always beats GitHub's.
5. **A failed save is not retried by itself.** Later changes are kept on screen and sent with
   **Retry Save** or **Submit review…**.
6. **Switching PRs with unsaved edits means discarding them.** There is no save and switch.
7. **Comments need a review first.** With no generated review or draft, the diff is read-only.
8. **A comment covers one new-side line**, so deleted lines cannot be commented on. A draft started on
   GitHub loses its ranges when saved, and a comment on a whole file becomes a general note.
9. **Editing a comment removes its suggested change.**
10. **A save that takes over 45 seconds shows as failed**, even if it later succeeds.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Move only the rejected comments off their lines | Cost 2 | Must find out which one failed |
| Check for a new head while a PR is open, and offer a reload | Cost 3 | Comments may need new lines while editing |
| Send the loaded review's ID, and stop if it changed | Cost 4 | Needs a merge or overwrite choice |
| Add **Save and switch** | Cost 6 | The switch waits for GitHub |
| Store a comment's side and range | Cost 8 | Changes the messages, both hosts and hidden data |

## Decisions

- **2026-12-26: A draft is saved on the commit the reviewer saw**, not the newest one, whose line numbers
  can point at other code. If a force push removed that commit, the comments go into the review text.
- **2026-12-26: Deleted lines take no comments** until a comment can store its side. Their number belongs
  to different code in the new file.
- **2026-10-19: The published text starts as a comment count**, because the summary was too long.
- **2026-09-26: Submitting keeps the draft's visible notes**, which GitHub would otherwise replace.
