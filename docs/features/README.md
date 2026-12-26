# Feature Specs

[← Architecture index](../../ARCHITECTURE.md)

One file per feature: what it is for, how it works in each host, what must not break, what it costs,
and other ways to build it. Read one before changing how a feature works.

[`PRODUCT.md`](../../PRODUCT.md) says what PR Pilot offers and how mature each part is,
[`docs/architecture/`](../architecture/) holds the detailed design rules, and
[`CODEMAP.md`](../../CODEMAP.md) lists every file. These specs link to them instead of repeating them.

## Features

| Feature | Where in the app | Main cost or limit today |
| --- | --- | --- |
| [Setup and AI providers](setup.md) | Setup screen; Settings | No working provider means no list, even after GitHub has answered |
| [Finding pull requests](pr-discovery.md) | Pull request list | Shows 50 pull requests, with no next page |
| [Notifications](notifications.md) | Settings → Notifications; IDE messages | VS Code stays silent until PR Pilot is used in that window |
| [Review generation](review-generation.md) | Review pane → Generate Review | A default review makes 4 to 16 model calls |
| [Review rules](review-rules.md) | Settings; review instructions | Built-in rules run first and can crowd out the user's own |
| [Incremental review](incremental-review.md) | Review changes since last review | Offered only before a draft exists |
| [Review activity](review-activity.md) | Activity panel; publish dialog | Claude's steps appear only after its process ends |
| [Diff view](diff-view.md) | Review pane → Files, Findings and diff | Existing review threads and CI annotations are not shown |
| [Chat, Verify and Suggest fix](chat-and-verify.md) | Review pane → Chat; comment menu | Every question resends the whole context to a new session |
| [Draft reviews](drafts.md) | Comments; Save now; Submit review… | Changing one comment replaces the whole GitHub draft |
| [Dismissal feedback](dismissal-feedback.md) | Delete comment → Reason | Nothing reads the counts |
| [Deep review](deep-review.md) (experimental) | Advanced review options | Any file change that IntelliJ notices discards the review |
| [Code intelligence](code-intelligence.md) (experimental) | VS Code settings, Copilot only | A missing language server looks like "no callers" |

## How to use these files

1. Pick a feature and read its **Constraints** first. An option that breaks one needs a product or
   design decision, not just a code change.
2. Measure before choosing. The costs listed are facts read from the code, such as call counts and
   limits. None have been timed. [Review benchmarks](../architecture/review-benchmarks.md) can
   measure review quality.
3. Compare the **Options to review**. They are ideas, not approved plans. The
   [roadmap](../../PRODUCT.md#roadmap) lists what is planned.
4. After a change ships, update the flow, delete the cost it fixed, and add a **Decisions** entry
   saying what was chosen and why.

This repository is public. Never describe an unfixed security weakness here.

## File layout

Java paths start after `com/jinloes/prpilot/`, or use any shorter ending of the real path.
TypeScript paths start at the repository root.

```markdown
# Feature name

[← Feature specs](README.md)

**Goal:** one sentence on what the user gets.

## How it works
Numbered steps, in the order they happen. Say where IntelliJ and VS Code differ.

## Code
Table of the files to open first.

## Constraints
What any new approach must keep true.

## Costs and limits
Numbered facts that the code confirms.

## Options to review
Table: option, what it improves, what it costs or risks.

## Decisions
Only when a choice has been made: date, choice and reason, newest first.
```
