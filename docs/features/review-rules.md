# Review rules

[← Feature specs](README.md)

**Goal:** apply a repository's conventions and known defect checks without repeating them each time.

## How it works

1. **Guidance files.** The engine reads `AGENTS.md` and `CLAUDE.md` (at the root and above changed
   files), `.claude/rules`, Copilot instruction files, contributing guides and the pull request
   template. Paths or globs in **Repository guidance files** are read first. `@path` imports are
   followed 3 levels deep, up to 20 files. The total is capped at 48,000 bytes.
2. **Instructions.** Focus areas and custom instructions come from the review form, or else from the
   active guidance profile or the defaults. **Remember for this repository** saves text that goes
   ahead of the custom instructions, up to 10,000 characters for each of 200 repositories.
3. **[Checklists](../architecture/review-checklists.md).** The prompt gains checks for each changed
   language, and for nine kinds of change such as CI workflows, dependencies, migrations and tests.
   Patterns choose them, not a model.
4. **Rules.** PR Pilot has 14 built-in YAML rules. An optional **Rules folder** adds up to 50 `.md`,
   `.yaml` or `.yml` files of 32 KB each. A YAML rule has a `name`, `description`, `trigger` and
   `prompt`. Any other file is plain text and always runs. A folder rule with a built-in's name
   replaces it, or turns it off with `enabled: false`.
5. **Triggers.** One model call without tools picks the YAML rules that apply. It sees the title,
   description, file list and signals scanned from the diff, but not the code. If it fails, all apply.
6. **Running rules.** Up to 25 rules run beside the main review: YAML rules in groups of three, plain
   text alone, and three groups at a time. A group gets 10 minutes and the whole step 12. Each finding
   names its rule in the rationale.
7. **Protobuf checks.** For up to 20 changed `.proto` files, the engine compares the old and new
   schema itself and gives the model up to 100 facts, such as a reused field number. Regenerated code
   is left out of the diff. See [protobuf review](../architecture/proto-review.md).

**Host differences:** the engine and setting names are shared. VS Code ignores the whole guidance list
if it has over 100 entries or one over 500 characters. IntelliJ has no such limit.

## Code

| Part | File |
| --- | --- |
| Guidance files | `review/BaseCommitContext.java`, `review/RepoGuidelinesReader.java` |
| Loading, picking and running rules | `review/LocalReviewRules.java`, `review/ReviewRulesPass.java` |
| Checklists | `review/TriggeredChecklists.java`, `review/LanguageChecklists.java` |
| Protobuf comparison | `review/ProtoSchemaChanges.java`, `review/GeneratedProtoCode.java` |
| Settings, IntelliJ | `settings/PluginSettings.java`, `settings/RepositoryReviewInstructions.java` |
| Settings, VS Code | `vscode-extension/src/reviewGuidanceProfiles.ts`, `vscode-extension/src/repositoryInstructions.ts` |

## Constraints

- Guidance comes only from the base commit, so a pull request cannot change its own rules.
- The rules folder is the user's own. Links inside it are not followed.
- Guidance and rules set expectations. A finding still needs evidence on a changed line.
- Checklists never include file paths, because the author controls them.

## Costs and limits

1. **Built-in rules take the first places.** If all 14 are picked, only 11 folder rules can run. The
   activity log names the ones skipped.
2. **Rules can go missing silently.** A wrong or relative folder path loads nothing and is only
   logged. Files past the first 50 are dropped without a log entry.
3. **Long guidance is cut without notice.** Contributing guides and the deepest folder files go first.
4. **Every group sends the whole diff again**, up to 9 times for YAML rules and 25 for plain text.
5. **The final check cannot veto a rule.** If it drops a rule finding, the engine puts it back unless
   confidence is low or a similar finding is close by.
6. **Chunked reviews weaken rules.** Rules then see at most 80 changed lines per file.
7. **Protobuf gaps are hidden.** The model is told which schemas could not be compared, not the user.
8. **Same-named repositories share instructions**, even on different GitHub hosts.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Run folder rules before built-in ones | Fixes cost 1 | Built-in checks are skipped instead |
| Show loaded, skipped and unreadable files in the activity log | Fixes costs 2, 3 and 7 | More lines to read |
| Let the final check drop a rule finding if it cites evidence | Fixes cost 5 | It has dropped valid findings before |
| Add the GitHub host to the repository key | Fixes cost 8 | Saved entries need migrating |

## Decisions

- **2026-10-16: Compute protobuf compatibility.** A hunk does not show the reserved statements, syntax
  or earlier fields that decide it, so the model would have to guess.
- **2026-10-01: Read configured guidance from the base commit.** Otherwise a pull request could add
  its own review policy.
