# Review activity

[← Feature specs](README.md)

**Goal:** show what a review is doing, and which checks did not finish, so the user knows where to look.

## How it works

1. When a review starts, the review pane shows the current step, the time taken and
   **Stop generation**. Opening the panel lists every step and when it began.
2. Steps come from the host (loading the diff, preparing the branch) and the engine (guidance, groups,
   coverage, rules, validation and finding counts). Tool names become labels such as **Reading files**.
3. When the review ends, the panel says how long it took. If a check did not finish, it says
   **Partial review** and lists **Incomplete checks**. The publish dialog repeats the list.
4. When a second reviewer ran, each finding names the model that reported it. Two names mean both did.
5. Files left out of the diff are not in this list. A coverage banner names them separately.

| Incomplete check | Shown when |
| --- | --- |
| Final validation | The final check failed. The draft is kept without low-confidence comments |
| Cross-file reconciliation | The last pass of a chunked review failed. Group results are shown |
| Hygiene | The logging and comments pass failed |
| Second reviewer | It failed, or ran over 3 minutes past the primary pass |
| Coverage follow-ups | A follow-up call failed |
| Review rules | A rule failed, over 25 were picked, or 12 minutes ran out |

**Host differences:** the panel and warnings are the same. IntelliJ gets steps by direct callback, and
VS Code through sidecar notifications. IntelliJ also shows **Sending review request…** before the
engine starts. VS Code starts with **Fetching PR data…**.

## Code

| Part | File |
| --- | --- |
| Panel and labels | `webview/src/components/ReviewPane/ReviewActivityLog.tsx`, `webview/src/components/ReviewPane/reviewActivity.ts` |
| Receiving steps and results | `webview/src/components/ReviewPane/useReviewHostMessages.ts` |
| Warning in the publish dialog | `webview/src/components/ReviewPane/ReviewFooter.tsx` |
| Engine steps | `review/ReviewPipelineService.java`, `review/ReviewRulesPass.java` |
| Provider steps | `review/ClaudeStreamParser.java`, `review/CopilotService.java` |
| Notifications to VS Code | `sidecar/StdioJsonRpcServerAsyncReviewHandlers.java` |
| Reviewer names | `review/ReviewerAttribution.java` |

## Constraints

- An incomplete check must never look like a passing one.
- `limitedPass` finds failures by the wording of engine messages. Changing a message in Java without
  changing it there removes the warning.
- Show only steps and tool names. [Provider text, reasoning and file contents](../architecture/hosts-and-sidecar.md#host-operation-correlation-and-acknowledged-state) stay off the screen.
- Send steps to the host from one thread, because host outputs are not thread-safe.

## Costs and limits

1. **No warning does not prove full coverage.** The model writes its own list of inspected files. The
   engine checks that the entries exist in the diff, not that the files were read.
2. **Claude's steps are not live.** Its output goes to a file that is read after the process ends, so
   steps arrive together with the wrong times. A pass can run 30 minutes with no new line.
3. **Rule and hygiene steps arrive late.** They run beside the primary pass but are shown after it.
4. **Some gaps are only logged:** missing base-commit guidance, a failed choice of risky hunks,
   uncovered files after the first 30, and an unreadable rules folder. Missing CI, commit or issue
   context, malformed comments and comments past the limit of 20 are not shown either.
5. **Warnings are lost on reload.** Selecting another pull request or reopening a saved draft clears
   them, including in the publish dialog.
6. **Partial provider text is sent and ignored.** Both hosts pass it to the pane, which drops it.
7. **Reviewer names are a match, not a record.** After the final check, findings are matched by file,
   category and distance of two lines. One with no match gets the primary model's name.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Send incomplete checks as data, not text | Removes the wording match and allows more kinds | New field or message in both hosts |
| Read Claude's output as it is written, as for Antigravity | Fixes cost 2 | Must handle half-written lines |
| Pass parallel steps through a locked queue | Fixes cost 3 | Steps from several passes mix together |
| Save incomplete checks with the draft | Fixes cost 5 | Changes the metadata stored in the GitHub draft |

## Decisions

- **2026-12-14: Keep the draft when an optional pass fails, and name what is missing.** Useful results
  survive without implying that the whole review succeeded.
- **2026-08-28: Do not show partial provider text.** This keeps private reasoning off the page.
