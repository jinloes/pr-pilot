# Local data and outcome logging

Inventory and design constraints for files PR Pilot reads and writes under `~/.pr-pilot`
(referenced from [ARCHITECTURE.md](../../ARCHITECTURE.md#local-data-files)).

Outside these files, the webview stores optional deletion feedback in localStorage under
`pr-pilot.dismissals.<reason>` as counts across comments, not per-PR or per-rule outcomes.
Cancelling or leaving the reason blank writes nothing. Storage failure never blocks deletion.
localStorage belongs to one web address. IntelliJ serves each PR Pilot tab from `127.0.0.1` on a port
chosen when the tab opens (`WebviewResourceServer`), so a tab on a new port starts with empty counts
and default pane sizes.

Draft recovery snapshots (at most 20 pull requests, comment text included, no tokens) are also kept
outside `~/.pr-pilot`: IntelliJ in its application settings file `prPilotDraftRecovery.xml`
(`DraftRecoveryStore`), VS Code in extension `globalState`. See
[Draft autosave](github-drafts-worktrees.md#draft-autosave).

## Files

| Path | Owner / Scope | Purpose |
|------|---------------|---------|
| `~/.pr-pilot/semantic-review.json` | User-authored | Machine-local semantic launch config (schema 1; read-only) |
| `~/.pr-pilot/semantic-worktrees.json` | `review-engine` | Retained worktree/head identities (`semantic-worktrees.lock`, `semantic-leases/<id>.lock`) |
| `~/.pr-pilot/pending-prs.json` | IntelliJ only | Saved-draft PR index (VS Code uses `globalState`; `.corrupt-<timestamp>` on quarantine) |
| `~/.pr-pilot/seen-prs.json` | IntelliJ only | Notified `owner/repo#number` set (VS Code uses `globalState`) |
| `~/.pr-pilot/review-outcomes.jsonl` | Both hosts | Append-only outcome hashes/metadata per submitted review |

## Semantic runtime and host state

The shared semantic runtime reads `~/.pr-pilot/semantic-review.json` (schema 1) as machine-local
launch configuration; it never writes that file or persists import baselines. Owned extracted
workers and per-call requests live in temporary directories outside the worktree and are removed
after their synchronous process calls finish. `semantic-worktrees.json` durably records retained
repository/worktree/head identities under `~/.pr-pilot`, guarded by `semantic-worktrees.lock`, while
`semantic-leases/<id>.lock` holds the active execution lease. Cancellation or restart releases
process locks, not retention: only explicit project-closed, lease-free, identity-checked, clean
non-force cleanup removes a retained worktree. The preparation binding itself is memory-only, so
restarting preserves maintenance access without granting authority to Continue.

`pending-prs.json` (with user-triggered `.corrupt-<timestamp>` quarantine copies that leave GitHub
drafts untouched) and `seen-prs.json` are IntelliJ-only (`PendingReviewIndex` and `SeenPRSet`); VS
Code persists the equivalent state via extension `globalState` (see
[Notification parity](hosts-and-sidecar.md#notification-parity)).

### Outcome logging is stateless because IntelliJ does not use ReviewSessionService
`reviews/recordOutcome` takes **both** the generated and the submitted comment sets from its caller
rather than the engine remembering the generated review between calls. The obvious design — snapshot
it in `ReviewSessionService.generate` — silently fails on IntelliJ, which calls
`ClaudeService`/`CopilotService`/`AntigravityService` in-process through `IntellijClaudeService` and
never touches `ReviewSessionService` at all (only the sidecar and the review benchmark use that type).
Each host therefore keeps the generated review per PR in a `generatedReviews` map until the draft is
submitted or deleted, and compares it with the last saved edits: IntelliJ's `lastResult`, VS Code's
`editedResult`. Classification, fingerprinting, and the base `promptVersion` stay
engine-owned, so the hosts hold UI state and implement no logic. The host supplies only the
snapshotted supervisor boolean; the engine uses it to suffix its own version and keep the two
pipeline modes separable. A draft **loaded from GitHub** is never logged: it was not generated in
this session, so diffing against it would record every comment as `kept`.

### The outcome log stores hashes, never comment text or file paths
`ReviewOutcomeLog` writes only `recordedAt`, `promptVersion`, `provider`, `model`,
`secondReviewerModel`, `commentFingerprint`, `outcome`, `type`, `severity`, `category`, `confidence`,
and `corroborated` (whether two reviewers reported the finding).
The fingerprint is a SHA-256 prefix over `file + line + whitespace-normalized body`, which is enough
to correlate the same finding across prompt versions — the log's entire purpose — without persisting
review prose or repository structure to disk. It is the only append-mode file under `~/.pr-pilot`:
the whole-file JSON stores use tmp+`ATOMIC_MOVE`, but rewriting a growing log on every submit does
not scale, so this one uses `O_APPEND` with a 5 MB `MAX_LOG_BYTES` cap because nothing prunes it. Every
failure is logged and swallowed — instrumentation must never break a review submission.
