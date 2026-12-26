# IntelliJ-assisted deep review (experimental)

[← Feature specs](README.md)

**Goal:** review a pull request with facts from IntelliJ's index that are proved to match its commit.

## How it works

1. **Enable IntelliJ-assisted review (experimental)** is off by default in both hosts. While off,
   the controls are hidden and the host rejects these requests.
2. The user opens **Review instructions (optional) → Advanced review options**, ticks
   **IntelliJ-assisted review** and clicks **Generate Review**. Incremental reviews never use it.
3. The pull request's repository must be the open project. The host reads the head commit and up to
   1 MB of diff. The engine creates a worktree at that commit and records it so it is kept.
4. The engine checks the user's hand-written `~/.pr-pilot/semantic-review.json`, which names trusted
   tools and the IntelliJ servers to use. See the [setup guide](../intellij-assisted-review.md).
5. The panel pauses with no model running. The user opens the worktree in IntelliJ 262 or newer with
   PR Pilot and MCP enabled, decides whether to trust it, and imports it. Importing can run its code.
6. **Continue / Retry** reads the head and diff again. If they or the settings changed, the user must
   prepare again. The first try may only start tracking imports. Then the user syncs once and retries.
7. Two proofs must agree. IntelliJ reports the project imported, indexed and saved, and a separate
   Java process matches every source file to the commit.
8. The engine collects problems for 20 changed files, matches and direct callers for 20 changed
   declarations, and the module and dependency lists, up to 64 KB in total. After 180 seconds it stops
   and says it took too long.
9. The chosen provider reviews the worktree with that evidence in its prompt and its usual read-only
   file tools. It cannot call IntelliJ. Inherited MCP servers and the second reviewer are off.
10. Both proofs run again before each model step and before the result is shown. If anything changed,
    the result is discarded and the panel returns with the reason.
11. The worktree stays until the user confirms its project is closed in every IDE and removes it
    under **Retained IntelliJ review worktrees**. If Git refuses, for example because of untracked
    files, the panel says so. If its folder was already deleted, only the entry is removed.

**Hosts:** the steps are the same. IntelliJ runs the engine inside the IDE. VS Code uses the sidecar,
limits preparation to 5 minutes and the review to 35, and still needs IntelliJ installed.

## Code

| Part | File |
| --- | --- |
| Prepare, collect, re-check | `review/SemanticReviewService.java` |
| Setup file, allowed IntelliJ calls | `review/SemanticRuntime.java`, `review/IjctlClient.java` |
| File check, kept worktrees | `review/SourceInventoryClient.java`, `review/SemanticWorktreeStore.java` |
| Import tracking in IntelliJ | `services/SemanticSnapshotService.java` |
| Hosts | `ui/DeepReviewController.java`, `vscode-extension/src/prHandlers.ts` |
| Panel | `webview/src/components/ReviewPane/DeepReviewSetup.tsx` |

## Constraints

- Only the user can switch to an ordinary review, with **Use ordinary review instead**.
- Only the user opens, trusts, imports or saves the project. The model never chooses IntelliJ calls.
- Neither proof replaces the other, and removal never uses force. See the
  [lifecycle contract](../architecture/semantic-review.md#opt-in-semantic-review-lifecycle).

## Costs and limits

1. **Every model step re-checks the whole repository.** Each check starts a Java process, walks the
   worktree three times and hashes every source file twice. Default settings need at least six.
2. **Any file change IntelliJ notices discards the review**, even in another open project, because
   the check includes an IDE-wide change counter.
3. **Setup repeats for every new commit.** Switching pull requests or restarting the host also loses
   a paused review, though its worktree stays.
4. **It cannot run on Windows.** Setup needs POSIX file permissions, and the error does not say so.
5. **Some repositories never pass:** those with submodules, source folders outside the worktree, over
   10,000 source files, or untracked files in a source folder, even ignored generated code.
6. **Worktrees pile up.** None expire, and a bad setup file is found only after one is created.
7. **Large diffs fit worse.** An unchunked review sends up to 1 MB instead of 250 KB, and diffs GitHub
   refuses to return cannot be used, though ordinary reviews rebuild them locally.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Check the setup file before creating a worktree | Fewer leftovers | Must be checked again with the worktree path |
| Run the full check only at the start and end | Fewer repository walks | A mid-review change wastes more model calls |
| Count changes in the review project only | Fewer discarded reviews | May miss a change that matters |

## Decisions

- **2026-09-29: One reviewer only.** A second reviewer cannot share the live proof.
- **2026-09-24: Off by default, and rejected when off.** An ordinary review must be the user's choice.
