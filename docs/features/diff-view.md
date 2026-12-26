# Diff view

[← Feature specs](README.md)

**Goal:** let the reviewer read the PR's changes next to the findings, and jump to the code in the
editor.

## How it works

1. Selecting a PR loads its diff in two sizes. The page shows the smaller one, up to 250 KB. The larger
   one, up to 1 MB, is used to check comment lines and for chunked reviews.
2. Only whole files are kept, and the largest are left out first. A banner counts and lists the missing
   files, and offers chunked review if that would include more.
3. If GitHub refuses a very large diff, the engine builds it with local Git from a checkout of the PR.
4. The diff shows before any review exists, but is read-only until there is a review or draft.
5. The **Files** tab is a folder tree with change type and comment count. The **Findings** tab lists
   comments by severity, then unanchored ones.
6. If the first comment is within the first 500 rows, only those rows are drawn until the reviewer picks
   **Show full diff** or something further down. Otherwise the whole diff is drawn.
7. Code is colored for 14 languages, by file extension. **Find**, or Ctrl/Cmd+F, marks matching rows.
8. **Open in editor** opens the file from the reviewer's own checkout, or a read-only copy from the PR if
   it is not there. **Open reviewed version** on a finding opens the exact reviewed commit, read-only, at
   that line.
9. A diff that cannot be displayed is shown as raw text and must be acknowledged before publishing.

| Host difference | IntelliJ | VS Code |
| --- | --- | --- |
| First display | Waits for both sizes, the draft and existing reviews | Shows the small diff, then loads the large one |
| Diff fails to load | No error is shown | Error with **Retry** |
| Files open in | A normal editor tab | A preview tab beside PR Pilot |
| Repository that must be open | The current project | The first workspace folder |
| **Open reviewed version** after an [incremental review](incremental-review.md) | Unavailable | Available if the commit still matches |

## Code

| Part | File |
| --- | --- |
| Layout, find, row limit | `webview/src/components/DiffViewer/DiffViewer.tsx` |
| Rows, comments, open buttons | `webview/src/components/DiffViewer/DiffViewerRows.tsx` |
| Colors | `webview/src/components/DiffViewer/diffSyntax.ts` |
| Missing-file banner | `webview/src/components/ReviewPane/ReviewContent.tsx` |
| Fetching and size limits | `sidecar/pr/PrDiffService.java` |
| Loading | `ui/WebviewPrSelectionController.java`, `vscode-extension/src/prHandlers.ts` |
| Opening files | `ui/WebviewPanel.java`, `vscode-extension/src/openFile.ts` |

## Constraints

- A missing file must be named or counted, never dropped silently. See
  [Large diff visibility](../architecture/review-diff-coverage.md#large-diff-visibility).
- A finding opens only at a commit the host has verified, and paths must stay inside the repository. See
  [Opening files](../architecture/webview-bridge-and-hosts.md#opening-diff-files-and-findings-in-the-ide-editor).

## Costs and limits

1. **Existing review threads and CI annotations are not shown.** They are fetched only as
   [context for the AI review](../architecture/review-comments-context.md).
2. **GitHub sends the same diff twice** for each selected PR, and each copy is then cut to size.
3. **Reopening a chunked review hides some comments.** The page goes back to the 250 KB diff, so comments
   on files beyond it are only previews in **Findings** and cannot be opened or edited.
4. **Large diffs are often drawn all at once**, because the 500-row limit needs an early comment.
5. **Find skips rows that are not drawn**, without saying so.
6. **Colors work one line at a time**, so block comments and multi-line strings look wrong.
7. **Open in editor may show different code.** The checkout can be on another branch, nothing says so, and
   the file opens at the top.
8. **The diff disappears** after a submit or delete until the PR is opened again. Merged PRs show none.
9. **There is no side-by-side view**, no way to expand hidden lines, and no "viewed" mark.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Show open threads and CI annotations on their lines | Reviewers see what was already said | The page needs structured data; hosts get prompt text today |
| Fetch once and cut both sizes from it | Cost 2 | The engine must return both |
| Load a missing file when it is chosen | Cost 3 | One request per file; line checks must include it |
| Draw only the visible rows | Cost 4 | Find, scrolling and screen readers need rework |
| Search the diff text instead of the page | Cost 5 | Needs its own match list and scrolling |
