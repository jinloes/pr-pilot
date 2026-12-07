package com.jinloes.prpilot.review;

import static com.jinloes.prpilot.review.ReviewPromptsTestSupport.fakePr;
import static com.jinloes.prpilot.review.ReviewPromptsTestSupport.fakeRequest;
import static org.assertj.core.api.Assertions.assertThat;

import com.jinloes.prpilot.model.LineComment;
import com.jinloes.prpilot.model.PRReviewRequest;
import com.jinloes.prpilot.model.ReviewResult;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

/**
 * Enforces PR Pilot's hybrid review harness invariants: bounded static prompt sizes, contract-only
 * instructions (no rigid file-reading or tool-wave choreography), compact provider system-prompt
 * replacement with explicit session budgets across all providers, and non-crowding hygiene caps.
 */
class HybridHarnessContractTest {

    static final int MAX_ORDINARY_FIRST_PASS_BYTES = 41_500;
    static final int MAX_RECALL_FIRST_PASS_BYTES = 36_000;
    static final int MAX_PROVIDER_SYSTEM_PROMPT_BYTES = 1_200;

    private static final List<Pattern> BANNED_CHOREOGRAPHY =
            List.of(
                    Pattern.compile(
                            "\\bread (?:every|each|all) changed files? in full\\b",
                            Pattern.CASE_INSENSITIVE),
                    Pattern.compile(
                            "\\b(?:list|read) (?:one|two|three|four|five|\\d+) or"
                                    + " (?:two|three|four|five|\\d+) sibling\\b",
                            Pattern.CASE_INSENSITIVE),
                    Pattern.compile(
                            "\\bread only their class declarations\\b", Pattern.CASE_INSENSITIVE),
                    Pattern.compile("\\bfocused tool waves\\b", Pattern.CASE_INSENSITIVE));

    private static int utf8Bytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8).length;
    }

    @Nested
    class PromptBudgetsAndStyle {

        @Test
        void firstPassPromptsStayWithinHybridByteCeilings() {
            String ordinary = ReviewPrompts.buildPrompt(fakeRequest());
            String recall =
                    ReviewPrompts.buildPrompt(
                            PRReviewRequest.builder(fakePr(), "").candidateRecall(true).build());

            assertThat(utf8Bytes(ordinary)).isLessThanOrEqualTo(MAX_ORDINARY_FIRST_PASS_BYTES);
            assertThat(utf8Bytes(recall)).isLessThanOrEqualTo(MAX_RECALL_FIRST_PASS_BYTES);
        }

        @Test
        void promptsAndSystemMessagesAvoidPrescriptiveExplorationChoreography() {
            List<String> surfaces =
                    List.of(
                            ReviewPrompts.buildPrompt(fakeRequest()),
                            ReviewPrompts.buildPrompt(
                                    PRReviewRequest.builder(fakePr(), "")
                                            .candidateRecall(true)
                                            .build()),
                            ReviewCritiquePrompts.buildCritiquePrompt(
                                    fakeRequest(), new ReviewResult("", "APPROVE", List.of())),
                            ReviewHygienePrompts.buildHygienePrompt(fakeRequest()),
                            ClaudeService.READ_ONLY_SYSTEM_MESSAGE,
                            ClaudeService.TOOL_FREE_SYSTEM_MESSAGE,
                            CopilotSdkRuntime.READ_ONLY_SYSTEM_MESSAGE,
                            CopilotSdkRuntime.TOOL_FREE_SYSTEM_MESSAGE,
                            AntigravityIsolatedWorkspace.READ_ONLY_SYSTEM_MESSAGE,
                            AntigravityIsolatedWorkspace.TOOL_FREE_SYSTEM_MESSAGE);

            for (String surface : surfaces) {
                for (Pattern banned : BANNED_CHOREOGRAPHY) {
                    assertThat(banned.matcher(surface).find())
                            .as("banned choreography %s found in surface", banned.pattern())
                            .isFalse();
                }
            }
        }
    }

    @Nested
    class ProviderSystemPromptParity {

        @Test
        void allProvidersReplaceVendorSystemPromptsWithCompactBudgetedInstructions()
                throws Exception {
            List<String> systemMessages =
                    List.of(
                            ClaudeService.READ_ONLY_SYSTEM_MESSAGE,
                            ClaudeService.TOOL_FREE_SYSTEM_MESSAGE,
                            CopilotSdkRuntime.READ_ONLY_SYSTEM_MESSAGE,
                            CopilotSdkRuntime.TOOL_FREE_SYSTEM_MESSAGE,
                            AntigravityIsolatedWorkspace.READ_ONLY_SYSTEM_MESSAGE,
                            AntigravityIsolatedWorkspace.TOOL_FREE_SYSTEM_MESSAGE);

            for (String msg : systemMessages) {
                assertThat(msg).isNotBlank();
                assertThat(utf8Bytes(msg)).isLessThanOrEqualTo(MAX_PROVIDER_SYSTEM_PROMPT_BYTES);
            }

            assertThat(ClaudeService.SAFE_CLI_ARGS)
                    .containsSequence("--system-prompt", ClaudeService.READ_ONLY_SYSTEM_MESSAGE);
            assertThat(ClaudeService.NO_TOOL_CLI_ARGS)
                    .containsSequence("--system-prompt", ClaudeService.TOOL_FREE_SYSTEM_MESSAGE);
            // Windows batch shims pass every argument through validateWindowsBatchToken.
            BinaryLocator.validateWindowsBatchToken(
                    ClaudeService.READ_ONLY_SYSTEM_MESSAGE, "system-prompt");
            BinaryLocator.validateWindowsBatchToken(
                    ClaudeService.TOOL_FREE_SYSTEM_MESSAGE, "system-prompt");

            assertThat(ClaudeService.READ_ONLY_SYSTEM_MESSAGE)
                    .contains(String.valueOf(ClaudeService.REVIEW_MAX_TURNS));
            assertThat(CopilotSdkRuntime.READ_ONLY_SYSTEM_MESSAGE)
                    .contains(String.valueOf(CopilotSdkRuntime.MAX_SESSION_TOOL_CALLS));
            assertThat(ReviewPrompts.promptVersionParts()).containsAll(systemMessages);
        }
    }

    @Nested
    class HygieneNonCrowding {

        @Test
        void hygieneSuggestionsNeverCrowdFunctionalIssuesOutOfTheFinalCommentCap() {
            StringBuilder diff = new StringBuilder();
            List<LineComment> functionalIssues = new ArrayList<>();
            for (int i = 1; i <= 18; i++) {
                String file = "src/Bug" + i + ".java";
                diff.append("diff --git a/")
                        .append(file)
                        .append(" b/")
                        .append(file)
                        .append("\n--- a/")
                        .append(file)
                        .append("\n+++ b/")
                        .append(file)
                        .append("\n@@ -0,0 +1,2 @@\n+int bug = ")
                        .append(i)
                        .append(";\n+log.info(\"x\");\n");
                LineComment issue = new LineComment(file, 1, "issue", "Functional bug " + i);
                issue.setSeverity("minor");
                issue.setCategory("correctness");
                issue.setConfidence("medium");
                functionalIssues.add(issue);
            }

            List<LineComment> rawHygiene = new ArrayList<>();
            for (int i = 1; i <= 15; i++) {
                String file = "src/Bug" + i + ".java";
                LineComment nit = new LineComment(file, 2, "suggestion", "Hygiene nit " + i);
                nit.setSeverity("minor");
                nit.setCategory("maintainability");
                nit.setConfidence("high");
                rawHygiene.add(nit);
            }

            InspectionManifest manifest = InspectionManifest.fromDiff(diff.toString());
            ReviewResult cappedHygiene =
                    ReviewPipelineFindings.capHygieneSuggestions(
                            new ReviewResult("", "COMMENT", rawHygiene));
            assertThat(cappedHygiene.getLineComments())
                    .hasSize(ReviewPipelineFindings.MAX_HYGIENE_SUGGESTIONS);

            ReviewResult restored =
                    ReviewPipelineFindings.restoreHygieneFindings(
                            new ReviewResult("ok", "COMMENT", functionalIssues),
                            cappedHygiene,
                            manifest);
            ReviewResult published = ReviewResultMerger.capFinal(restored);

            assertThat(published.getLineComments()).hasSize(ReviewResultMerger.MAX_COMMENTS);
            assertThat(published.getLineComments())
                    .filteredOn(c -> "issue".equals(c.getType()))
                    .hasSize(18);
        }
    }
}
