# Experimental code intelligence

[← Feature specs](README.md)

**Goal:** let Copilot look up callers, definitions and types through the IDE, not just by text search.

## How it works

1. In VS Code, the user picks Copilot and turns on **Let Copilot use VS Code language servers
   (experimental)** in PR Pilot settings (`pr-pilot.experimentalVsCodeCodeIntelligence`). It is off
   by default.
2. Each review or chat question starts a small MCP server on `127.0.0.1` with a random port and a new
   token. The extension sends both to the engine, which refuses any address that is not local.
3. Copilot gets five read-only tools: `find_references`, `find_definition`, `find_implementations`,
   `type_info` and `search_symbols`. The first four take a file, a symbol and an optional line.
4. The server finds the symbol in the file's text, at the match nearest the line or else the first,
   and asks VS Code's language services about that position.
5. Answers come from the reviewer's own checkout of the repository, not the review worktree. Each one
   says so, gives the commit when known, and tells the model to confirm lines in the worktree.
6. The tools are available to the first review pass, each batch of a chunked review, final validation
   and chat, including **Verify**. Rules, hygiene, coverage follow-ups and the second reviewer never
   get them. The server closes when the request ends.
7. Each file read or language service call may take 15 seconds. An answer holds up to 100 locations,
   50 symbols or 4,000 characters of type information.

**Hosts:** only VS Code has this. IntelliJ has no setting for it and gives Copilot no lookup tools,
even when the project is indexed. PR Pilot adds IntelliJ facts only through
[deep review](deep-review.md), which works differently and never uses these tools:

| | Code intelligence | Deep review |
| --- | --- | --- |
| Hosts and providers | VS Code, Copilot only | Both hosts, every provider |
| Who chooses lookups | The model, while reviewing | The engine, before the review |
| Code it reads | The local checkout, at any commit | A worktree at the pull request's commit |
| When it fails | The review continues without it | The review stops |

## Code

| Part | File |
| --- | --- |
| Tools, limits and path checks | `vscode-extension/src/codeIntelligence.ts` |
| Local server and token | `vscode-extension/src/codeIntelligenceServer.ts` |
| VS Code language service calls | `vscode-extension/src/codeIntelligenceVscode.ts` |
| Starting it, choosing the checkout | `vscode-extension/src/reviewHandlers.ts`, `vscode-extension/src/worktree.ts` |
| Checks and Copilot session | `review/HostCodeIntelligence.java`, `review/CopilotSdkRuntime.java` |
| What the model is told | `review-prompts/host-code-intelligence.md` |

## Constraints

- The server stays local, needs a new token for each request, and never changes files.
- Turning this on must not give the model any other MCP tool. Copilot may use these five by name.
- The model picks paths while reading untrusted text, so every path must stay inside the checkout.
- A lookup failure must never fail the review.
- Every answer must say that the checkout may be at a different commit.
- Follow [Host code intelligence over MCP](../architecture/providers.md#host-code-intelligence-over-mcp).

## Costs and limits

1. **A missing language server looks like no callers.** An empty reply from VS Code becomes
   "0 references", with no sign that nothing was able to answer.
2. **Answers can describe different code.** Files the pull request adds are usually not found.
3. **Nothing says when lookups are unavailable.** A server that fails to start only logs a console
   warning. Tool names in **Review activity** are the only sign that lookups were used.
4. **Lookups and file reads share one budget** of 40 tool calls per session.
5. **Listing results opens files.** One answer can open up to 100, one at a time, with no time limit.
6. **The text match can be the wrong symbol**, such as a word in a comment.
7. **The checkout may not be open in VS Code.** A folder next to the workspace is accepted too, and
   language servers may not have indexed it.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Report "no answer" separately from "no results" | Fixes cost 1 | Needs a test that a language server is ready |
| Add the lookup status to **Review activity** | Fixes cost 3 | One more line in every review |
| Answer the same tools from IntelliJ's index | Same help in both hosts | A new server in the plugin, with the same commit mismatch |

## Decisions

- **2026-11-06: Read the open checkout, not the worktree.** Language servers index only the open
  workspace, and one asked about a worktree file returned positions from the wrong copy.
