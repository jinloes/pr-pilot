# Dismissal feedback

[← Feature specs](README.md)

**Goal:** let the reviewer say why a comment was removed, without storing anything about the PR.

## How it works

1. The reviewer deletes a comment from its menu in the diff, or from **Unanchored comments**.
2. The confirmation has an optional **Reason** list: Incorrect, Intentional behavior, Duplicate, or Not
   important. It starts on **No feedback**.
3. **Delete** removes the comment first. If a reason was chosen, the page then adds one to that
   reason's count. **Cancel**, or no reason, records nothing.
4. The removal reaches GitHub with the next [draft save](drafts.md). The reason goes nowhere else: not
   to the host, GitHub or the AI provider.

**Stored:** one number per reason, in the PR Pilot page's browser storage, under
`pr-pilot.dismissals.<reason>`.

**Deliberately not stored:** comment text, file, line, PR, repository, rule, severity, provider, model
or time.

The dialog and counting are shared, so both hosts behave the same. Only how long counts last differs:

- **IntelliJ** serves the page from a local port chosen each time a PR Pilot tab opens. Browser storage
  belongs to one address and port, so a new tab normally starts from zero.
- **VS Code** shows the page in its own webview and leaves that storage to VS Code. The extension keeps
  no copy of the counts.

A separate log records whether each generated comment was kept, edited or deleted when a review is
submitted. It holds no reasons. See
[the outcome log](../architecture/local-data.md#the-outcome-log-stores-hashes-never-comment-text-or-file-paths).

## Code

| Part | File |
| --- | --- |
| Dialog, reasons and counting | `webview/src/components/DiffViewer/DeleteCommentContent.tsx` |
| Delete from the diff | `webview/src/components/DiffViewer/DiffViewerRows.tsx` |
| Delete an unanchored comment | `webview/src/components/ReviewPane/OrphanComments.tsx` |
| Local port for the page in IntelliJ | `ui/WebviewResourceServer.java` |
| Separate outcome log | `review/ReviewOutcomeLog.java` |

## Constraints

- A reason is always optional. Neither the list nor a storage failure may block a delete.
- Counts must not identify a PR, a repository or a comment.
- Nothing is sent off the computer. The dialog promises this.
- A deleted comment is not proof of a wrong finding. See
  [success metrics](../../PRODUCT.md#success-metrics).

## Costs and limits

1. **Nothing reads the counts.** No screen, export or report uses them, and users cannot clear them.
2. **IntelliJ counts do not last.** A tab on a new port cannot see the old ones.
3. **Counts cannot be tied to a cause**, such as a rule, severity, provider or model.
4. **Other ways to remove a comment are not counted:** a [Verify](chat-and-verify.md) card's delete, the
   review quality fixes, deleting the draft, and regenerating the review.
5. **There is no total or date.** Deletes without a reason are not counted.
6. **Renaming a reason starts a new count**, because the label is part of the storage key.
7. **A damaged count stays damaged.** The page logs a warning and records nothing for that reason.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Send the reason to the host and store it with other local data | Counts last in both hosts | A new message and a new file |
| Add the reason to the outcome log | Joins it to severity, provider and model | The log holds a hash per comment, more than a plain count |
| Show the counts in Settings, with a reset | Users see what is stored | Little value until the counts last |
| Count per [rule](review-rules.md) name | Shows which rules are noisy | Private rule names would be stored |
| Remove the feature | Less to explain | Loses the only record of why findings are rejected |

## Decisions

- **2026-12-14: Store only a count per reason, on this computer.** This gives up analysis of single
  findings in return for privacy.
