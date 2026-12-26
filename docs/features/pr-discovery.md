# Finding pull requests

[← Feature specs](README.md)

**Goal:** show the pull requests worth opening next, and which changed since the user reviewed them.

## How it works

1. The list opens on **Current repo** and **open**. Other scopes are **Review requested**, **Assigned
   to me** and **Authored by me**; other states are **closed** (which includes merged) and **all**.
   Changing either one, or clicking **Refresh**, runs a new search.
2. The current repository comes from the `origin` remote in local Git files. IntelliJ looks in the
   project folder, VS Code in the first workspace folder, and both walk up to parent folders. If none
   is found, the list shows the user's own pull requests and says so.
3. One GitHub search asks for the 51 most recently updated matches and keeps 50. If there was a 51st,
   the list says it is showing the first 50.
4. The engine then asks GitHub who the user is and, in one query for all rows, for each head commit
   and the user's last submitted review. A review of the head commit shows **Reviewed**, a review of
   any other commit shows **Updated since your review**, and no review shows no badge.
5. Each of those two requests gets one 3-second try. If one fails, the list still appears, with a
   note that review status is unavailable.
6. The host adds a **Review draft** badge from its local index and sorts rows by creation date, newest
   first. Rows appear only if the [provider check](setup.md) passes.
7. The repository menu and the text filter (title, author, repository or number) narrow the loaded
   rows. **Why?** explains what the current settings leave out.
8. After the user submits a review, the row changes to **Reviewed** without asking GitHub.

## Code

| Part | File |
| --- | --- |
| Search, scopes and the 50-row limit | `sidecar/pr/PrListService.java`, `sidecar/pr/PrSearchQueryService.java` |
| Review status | `sidecar/pr/PrReviewStatusService.java` |
| Repository detection | `sidecar/repo/RepoDetector.java`, `sidecar/repo/GitConfigOriginReader.java` |
| IntelliJ loading | `ui/PRToolWindowFactory.java`, `ui/WebviewPrListController.java` |
| VS Code loading | `vscode-extension/src/prHandlers.ts` |
| List, filters and notes | `webview/src/components/PRList/PRList.tsx`, `webview/src/components/PRList/PRListNotices.tsx` |

The [discovery sequence](../../diagrams/pr-discovery-sequence.md) shows every call in order.

## Constraints

- Search rules live only in the engine, so both hosts return the same list.
- A review status failure must not fail the list or look like "not reviewed".
- The badge and [incremental review](incremental-review.md) must use the same "last review" rule.
- Opening a [notification](notifications.md) must not replace a known review status with an unknown.

## Costs and limits

1. **Only 50 pull requests, with no next page.** The text filter searches those 50, not GitHub.
2. **The 50 are chosen by last update but shown by creation date**, so gaps can be anywhere.
3. **Every load sets the repository menu back to the current repository** when it has a row. In
   **Review requested**, that hides other repositories until the user picks **All repos** again.
4. **One error hides every badge.** If GitHub reports an error for any row, no row gets a status.
5. **"Updated since your review" means the head commit changed.** A rebase or a merge from the base
   branch counts, even if the pull request's own code did not change.
6. **Each load starts one `gh` process and makes three GitHub requests.** IntelliJ adds a second
   process and one or two requests for starred repositories, needed only when no repository is found.
7. **Linked worktrees are not recognized.** In a folder made by `git worktree add`, the list shows
   the user's own pull requests.
8. **The remote's host is ignored.** An `origin` on another server is searched by the same owner and
   name on the configured GitHub.
9. **The list never refreshes by itself**, and closing the tab forgets the scope and state.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Add **Load more**, or send the text filter to GitHub | Fixes cost 1 | More searches; review status is limited to 50 rows per query |
| Sort rows by last update | The cut falls at the end of the list | The engine must also return the update time |
| Set the repository menu only in the **Current repo** scope | Fixes cost 3 | Cross-repository scopes start longer |
| Keep the status of rows GitHub did answer | Most badges survive one bad row | The list must show which rows are unknown |
| Look for `config` in a worktree's common Git folder | Fixes cost 7 | More Git layouts to test |

## Decisions

- **2026-09-26: Keep the list when a refresh fails.** The rows, review and chat stay usable.
- **2026-09-01: Give review status one short try.** It must not hold back a list that has loaded.
- **2026-07-01: Include GitHub draft pull requests**, so authors can find their unfinished work.
