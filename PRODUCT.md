# PR Pilot

## Product vision

Help developers decide whether a GitHub pull request is ready to merge, from their IDE.
A good review saves time even when it produces no comments: the reviewer knows what
changed, what was checked, and where their own judgment is still needed.

## Target users

The primary user is a developer reviewing a teammate's PR in IntelliJ or VS Code.
They need to understand unfamiliar changes, challenge findings and return after updates.
Maintainers also need to apply repository conventions consistently without making every
reviewer repeat the same instructions.

## Product principles

- Prefer a few actionable findings to a long list of plausible concerns.
- Show evidence and uncertainty. An incomplete check is not a passing check.
- Keep the reviewer in control of what gets published.
- Minimize retained data and explain what leaves the machine.

## Core user journeys

1. **Find work.** Complete setup, select a PR scope and open a change that needs review.
2. **Understand the change.** Inspect the diff, generate a draft and check activity for
   failures or omissions before relying on the result.
3. **Challenge a finding.** Verify it against the code, inspect the evidence, then keep,
   edit or remove the comment. A second assessment is advice, not proof.
4. **Publish deliberately.** Save or resume a GitHub pending review, inspect the final
   comments and confirm Approve, Comment or Request Changes.
5. **Return after a push.** Look for **Updated since your review**, request an incremental
   review and check whether PR Pilot used that scope or fell back to the full PR.

## Feature inventory

Review prompts cover rollback replay, end-to-end waits, writes after timeout, bounded result selection and reuse of existing service boundaries. These are model checks, not deterministic guarantees.

This describes the source tree, not necessarily the latest downloadable build. See the
[installation guide](README.md#install-a-beta) for distribution and prerequisites, and the
[feature specs](docs/features/README.md) for how each feature works and what it costs.

**Shipped** means available in a stable release. **Beta** means implemented for prerelease
use. **Experimental** means opt-in or limited support. **Planned** means selected for
future work. **Under consideration** means a hypothesis, not a commitment.

| Capability | Status | Hosts | Important limit |
| --- | --- | --- | --- |
| PR discovery and notifications | Beta | Both | Setup checks include the selected provider before loading the list. |
| AI review, repository guidance and custom rules | Beta | Both | Requires a configured provider. Diff budgets and rule limits can exclude work. |
| Optional second reviewer | Beta | Both | Runs a second model from the same provider. The review waits at most three minutes for it after the main pass. |
| Behavioral review rules | Beta | Both | Triggered checks cover superseded results, partial batches, field presence, cancellation and existing consumers. They depend on available contract and caller evidence. |
| Activity and incomplete-check warnings | Beta | Both | Warnings reflect reported failures and skips, not proof that every line was inspected. |
| PR chat and Verify | Beta | Both | Verify uses a fresh session with the configured provider, not a different model by default. It asks the model to keep drafts when evidence is inconclusive. |
| Draft editing, recovery and submission | Beta | Both | GitHub holds pending reviews. Recheck anchors after new commits. |
| Optional dismissal reasons | Beta | Both | Manual deletion records local counts by reason, not per-rule outcomes. |
| Incremental review | Beta | Both | Compares changes, not whether prior discussion threads are resolved. |
| IntelliJ-assisted deep review | Experimental | Both | Off by default. Needs IntelliJ IDEA 262 or newer on macOS or Linux, a hand-written setup file, and a project import for each review. |
| Experimental code intelligence for Copilot | Experimental | VS Code | Requires opt-in and the Copilot provider. |

## Roadmap

| Horizon | Status | Reviewer outcome and how to evaluate it |
| --- | --- | --- |
| Now | Beta | Validate fresh verification, incomplete-check warnings and optional dismissal feedback. Reviewers should be able to identify a missed check and challenge a bad finding without publishing it. |
| Next | Under consideration | Compare previous concerns against new commits. Reviewers should be able to trace each assessment to the original discussion and changed lines. |
| Next | Under consideration | Try a short briefing with risk areas and a suggested reading order. Check whether reviewers locate important changes faster without missing defects. |
| Later | Under consideration | Separate PR browsing from provider setup. Check whether a new reviewer can reach a diff before configuring AI. |

## Non-goals

PR Pilot is not an autonomous approver, a replacement for CI, or a team productivity
scorecard. It should not resolve conversations on a reviewer's behalf.

## Success metrics

Evaluate time from opening a PR to a considered review alongside missed defects on known
benchmark cases. Faster reviews are not an improvement if important defects are missed.
Use [paired stage evaluations](docs/architecture/review-benchmarks.md#layered-provider-canary-and-stage-isolated-golden-evals)
to check that a defect is caught without flagging its corrected or intentional counterpart.
Recorded replay checks the pipeline, not model accuracy.
Prompt changes can be compared offline against a Git revision. Measuring model quality and
latency requires explicitly opted-in provider runs, which may incur charges.
Compare retained, edited and removed findings with explicit feedback. Removal alone is
not evidence of a false positive. These are evaluation criteria, not reported usage data.

## Product decisions

- **Separate verification from ordinary chat.** Keep PR evidence and the selected comment,
  but exclude earlier turns and other review conclusions to reduce anchoring.
- **Keep useful partial results.** When an optional pass fails, preserve the draft and
  explain what still needs inspection rather than implying the whole review succeeded.
- **Keep feedback local.** Aggregate reasons without storing comment text or PR identifiers
  in the counters. This trades per-finding analysis for privacy. See [local data](docs/architecture/local-data.md).

Update this document with product changes, not as a release log. Use the
[architecture guide](ARCHITECTURE.md) for constraints and the [code map](CODEMAP.md)
to verify behavior in the implementation.
