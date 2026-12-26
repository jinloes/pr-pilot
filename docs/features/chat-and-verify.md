# PR chat, Verify and Suggest fix

[← Feature specs](README.md)

**Goal:** let the reviewer question the PR, challenge a draft comment, and reuse a good answer.

## How it works

1. **Chat** works once a PR is selected, with or without a review. The reviewer types a question, or
   selects text and picks one of four ready-made questions from the right-click menu.
2. Both hosts send the PR title, author, description, review diff, generated review and selected text.
   The engine fits this into the prompt: up to 60,000 characters of diff, the last 10 turns at 4,000
   each, and 8,000 of selected text.
3. The provider runs in a temporary checkout of the PR head with read-only file tools. Without a
   checkout, chat stops with an error.
4. **Verify** sends one draft comment, its rationale, its diff hunk and the PR context. It leaves out
   earlier turns and the generated review.
5. The answer is a card: **Valid**, **Invalid** or **Unclear**, the reason, the evidence checked, and a
   suggested action. **Delete this comment** or **Replace comment text** applies it.
6. **Suggest fix** asks for an example patch and keeps earlier turns and the generated review.
   **Add patch to comment** appends it as a collapsed diff, up to 12,000 characters.
7. A result applies only to the comment it was requested for. If that comment was edited or removed,
   the card says so and changes nothing.
8. **Add to review** on a normal reply asks for a diff line, then opens a new comment with the reply as
   editable text. Changes are saved with the [draft](drafts.md).

| Host difference | IntelliJ | VS Code |
| --- | --- | --- |
| Question during a review | Both run | The question stops the review; a new review stops an answer |
| Earlier turns | Forgotten each time a PR is selected | Kept per PR until **Clear** or the tab closes |
| Language-server lookups | None | Optional with Copilot: [code intelligence](code-intelligence.md) |

## Code

| Part | File |
| --- | --- |
| Chat pane and result cards | `webview/src/components/ChatPane/ChatPane.tsx` |
| Verify and Suggest fix prompts | `webview/src/components/ReviewPane/verifyPrompt.ts` |
| Applying results, placing replies | `webview/src/components/ReviewPane/useReviewController.ts` |
| Prompt and limits | `review/ReviewChatPrompts.java` |
| Host chat state | `ui/PrChatController.java`, `vscode-extension/src/reviewHandlers.ts` |

## Constraints

- Verify must not see earlier turns or other findings, in either host.
- A result must never change a comment other than the one it was requested for.
- The engine owns every prompt limit, so answers do not differ by host. See
  [PR chat scope](../architecture/webview-bridge-and-hosts.md#pr-chat-scope).
- A chat reply has no line. The reviewer picks it; PR Pilot never guesses.

## Costs and limits

1. **Every question starts a new provider session** and sends the whole context again.
2. **The review model setting is ignored** with Claude and Copilot, which answer with their default
   model. Only Antigravity uses it.
3. **Only one Verify or Suggest fix can wait.** Another click replaces the one that was waiting.
4. **Extra text around the JSON loses the card.** The answer shows as plain text with no apply button.
5. **Deleting from a Verify card has no confirmation, undo** or [reason](dismissal-feedback.md).
6. **Chat sees the last saved comments**, not edits waiting for autosave.
7. **Unanchored comments have no Verify or Suggest fix**, and notes have no Suggest fix.
8. **Messages are not stored.** They clear when another PR is selected.
9. **A stuck answer takes long to fail:** 10 minutes, or 30 with Copilot. **Stop** ends it sooner.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Let VS Code run chat and a review together | Questions no longer stop a review | Two provider processes; cancel must track both |
| Use the review model, or add a chat model setting | Cost 2 | May be slower or cost more |
| Queue Verify requests | Cost 3 | Needs a visible queue and a way to cancel |
| Verify with a second provider or model | A more independent opinion | A second provider must be set up |
| Confirm or offer undo for a Verify delete | Cost 5 | One more click per bad finding |

## Decisions

- **2026-12-16: An unclear verdict must keep the comment.** Missing evidence is not grounds to delete or
  rewrite it. The prompt asks for this; the parser does not enforce it.
- **2026-12-14: Verify runs in a fresh session**, so earlier conclusions do not anchor the model.
- **2026-11-04: Patches attach as a collapsed diff.** A GitHub suggestion can replace only the commented
  lines, and most patches change several places.
