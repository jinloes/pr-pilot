# New pull request notifications

[← Feature specs](README.md)

**Goal:** tell the user when a pull request needs their review, without opening PR Pilot to check.

## How it works

1. Notifications are off by default. There are two sources: pull requests that request the user's
   review (on by default) and new ones in starred repositories (off by default). The interval is
   5 minutes, and settings accept 1 to 60.
2. IntelliJ starts one shared poll when a project opens. VS Code starts one in each window, once
   PR Pilot has been used there. Both check at once, then at every interval.
3. Each source searches GitHub for open, non-draft pull requests and reads the 50 most recently
   updated. The starred source first loads up to 200 starred repositories and uses the first 25.
4. A pull request is new if its `owner/repo#number` is not in the local seen list. The first check
   only fills that list. Changing the on/off switch, a source or the base URL starts it again.
5. Each check shows at most three notices, review requests first, then one summary for the rest. A
   pull request found by both sources is labeled **Review requested**. One with a saved review draft
   is not shown.
6. **Open in PR Pilot** opens the editor tab, loads the pull request and pins it at the top of the
   list with a **From notification** badge. If the open review has unsaved edits, PR Pilot asks before
   switching. **Open PR Pilot** on the summary only opens the tab. IntelliJ uses the first open
   project, and VS Code the window that showed the notice.
7. Settings show the last check and any error, and offer a retry. VS Code also shows a warning after
   two failed or partly failed checks in a row, at most once every 30 minutes.

## Code

| Part | File |
| --- | --- |
| IntelliJ polling and balloons | `services/PRNotificationService.java`, `services/PRNotificationStartup.java` |
| IntelliJ seen list | `services/SeenPRSet.java` |
| Opening from IntelliJ | `ui/PRToolWindowFactory.java`, `ui/PrPilotUiCoordinator.java` |
| VS Code polling and messages | `vscode-extension/src/notificationPoller.ts` |
| VS Code rules for new, limits and health | `vscode-extension/src/notifications.ts` |
| Search and starred repositories | `sidecar/pr/PrSupplementalService.java` |

IntelliJ keeps the seen list in `~/.pr-pilot/seen-prs.json`, and VS Code in its own extension
storage. It holds pull request keys only. See [Local data](../architecture/local-data.md).

## Constraints

- Turning notifications on must not announce pull requests that already exist.
- A pull request stays on the seen list after it leaves the search results.
- The label must say why the user was notified. A starred repository is not a review request.
- The rules exist twice, in Java and TypeScript, so a change must be made in both hosts.

## Costs and limits

1. **VS Code stays silent until PR Pilot is used in a window.** Only showing its view or running one of
   its commands starts the extension.
2. **Each VS Code window checks and notifies separately**, so two can announce the same pull request.
3. **"New" means not seen before, not recently opened.** An old pull request is announced when its
   repository moves into the first 25 starred, or when an update moves it into the top 50.
4. **Later events are never announced**, such as a repeated review request or a new push.
5. **Starred repositories after the first 25 are not watched**, and settings do not say so.
6. **The seen list keeps 500 entries**, so an old, still open pull request can be announced again.
7. **With both sources on, each check makes up to four GitHub requests and starts three `gh`
   processes.** The starred list is loaded again every time.
8. **IntelliJ reports failed checks only in settings.** On first use, both sources must succeed in the
   same check before either one can announce anything.
9. **In VS Code, opening a notice for the pull request already on screen selects it again**, which
   cancels a running review or chat. IntelliJ only brings the tab forward.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Start the VS Code extension when VS Code opens | Fixes cost 1 | The Java sidecar would start in every window unless it waits until needed |
| Let one VS Code window poll for all of them | Fixes cost 2 and saves requests | Another window must take over when it closes |
| For starred repositories, compare the creation date with the last check | Fixes most of cost 3 | Must handle time offline |
| Let the user choose repositories instead of using stars | Fixes cost 5 | A new setting in both hosts |
| Warn in IntelliJ after repeated failures | Matches VS Code | One more message when offline |

## Decisions

- **2026-11-19: At most three notices per check.** Time away from the IDE produced a burst.
- **2026-08-26: VS Code fills the seen list per source**, so one failure does not discard the other.
- **2026-06-16: Keep seen pull requests after they leave the results.** They can drop out and return.
