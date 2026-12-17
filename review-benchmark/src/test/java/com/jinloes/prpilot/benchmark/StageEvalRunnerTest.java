package com.jinloes.prpilot.benchmark;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.jinloes.prpilot.model.LineComment;
import com.jinloes.prpilot.model.ReviewProvider;
import com.jinloes.prpilot.model.ReviewResult;
import com.jinloes.prpilot.review.ReviewStageReplay;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

class StageEvalRunnerTest {
    @Test
    void exactTrialsRejectWrongMeaningAndFileLevelMatchesAndCountDuplicates() throws Exception {
        var references = PromptTrial.references(BehavioralRuleCases.cases().getFirst());
        var reference = references.getFirst();
        var wrong = new Finding("wrong", reference.path(), reference.line(), "Unrelated concern");
        var file = new Finding("file", reference.path(), 0, reference.body());
        assertThat(PromptTrial.matchExact(references, List.of(wrong, file), null).matches())
                .isEmpty();
        var duplicate =
                new Finding("duplicate", reference.path(), reference.line(), reference.body());
        var outcome = PromptTrial.matchExact(references, List.of(reference, duplicate), null);
        assertThat(outcome.matches()).hasSize(1);
        assertThat(outcome.extras()).containsExactly(duplicate);
        assertThat(
                        PromptTrial.matchExact(
                                        references,
                                        List.of(file),
                                        pairs -> {
                                            throw new AssertionError(
                                                    "File-level candidate reached judge");
                                        })
                                .misses())
                .hasSize(1);
    }

    @Nested
    class BundledGoldenCorpus {
        @Test
        void countsUnexpectedLocationsRepeatedAnchorsAndValidationLosses() throws Exception {
            var pair = BehavioralRuleCases.cases().subList(0, 2);
            var summary =
                    StageEvalRunner.evaluateSuite(
                            "fake",
                            pair,
                            (example, request, stages, status) -> {
                                status.accept(ReviewStageReplay.LIVE_CALL_STATUS);
                                if (example.expectedKeptAnchors().isEmpty()) {
                                    return new ReviewResult(
                                            "",
                                            "COMMENT",
                                            List.of(
                                                    new LineComment(
                                                            "other.js", 1, "issue", "noise")));
                                }
                                status.accept(
                                        "Validation dropped finding at operation.js:2 — draft");
                                return new ReviewResult("", "APPROVE", List.of());
                            });
            assertThat(summary.passedCases()).isZero();
            assertThat(summary.anchorPrecision()).isZero();
            assertThat(summary.cleanCaseFalsePositiveRate()).isOne();
            assertThat(summary.expectedAnchorsDroppedByValidation()).isOne();
            assertThat(summary.liveCalls()).isEqualTo(2);
            var repeated =
                    StageEvalRunner.evaluateSuite(
                            "fake",
                            List.of(pair.getFirst()),
                            (example, request, stages, status) -> {
                                var finding =
                                        new LineComment("operation.js", 2, "issue", "late write");
                                finding.setRationale("rule: stale-async-completion");
                                return new ReviewResult("", "COMMENT", List.of(finding, finding));
                            });
            assertThat(repeated.allPassed()).isFalse();
            assertThat(repeated.repeatedAnchors()).isOne();
            assertThat(repeated.anchorPrecision()).isEqualTo(0.5);
        }

        @Test
        void failedPassCannotMasqueradeAsCleanControl() throws Exception {
            var summary =
                    StageEvalRunner.evaluateSuite(
                            "fake",
                            List.of(BehavioralRuleCases.cases().get(1)),
                            (example, request, stages, status) -> {
                                status.accept("Rule stale-async-completion failed; continuing");
                                return new ReviewResult("", "APPROVE", List.of());
                            });
            assertThat(summary.allPassed()).isFalse();
            assertThat(summary.anchorPrecision()).isNull();
            assertThat(summary.cleanCaseFalsePositiveRate()).isNull();
        }

        @Test
        void allCuratedStageCasesPassWithPerfectRecallAndFalsePositiveSuppression()
                throws Exception {
            StageEvalRunner.SuiteSummary summary = StageEvalRunner.runDeterministicDefaultCorpus();

            assertThat(summary.totalCases()).isEqualTo(49);
            assertThat(summary.cases()).filteredOn(c -> !c.passed()).isEmpty();
            assertThat(summary.anchorPrecision()).isEqualTo(1.0);
            assertThat(summary.cleanCaseFalsePositiveRate()).isZero();
            assertThat(summary.liveCalls()).isZero();
            assertThat(summary.truePositiveRecall()).isEqualTo(1.0);
            assertThat(summary.falsePositiveSuppressionRate()).isEqualTo(1.0);
        }
    }

    @Nested
    class RunCli {

        @Test
        void filtersCasesWithOnlyFlagAndRendersJsonReport() throws Exception {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            ByteArrayOutputStream err = new ByteArrayOutputStream();

            int code =
                    StageEvalRunner.runCli(
                            new String[] {
                                "--only",
                                "ci-duplicate-suppressed",
                                "--only",
                                "safe-suggestion-preserved",
                                "--json"
                            },
                            new PrintStream(out, true, StandardCharsets.UTF_8),
                            new PrintStream(err, true, StandardCharsets.UTF_8));

            assertThat(code).isZero();
            String json = out.toString(StandardCharsets.UTF_8);
            assertThat(json)
                    .contains("\"totalCases\" : 2")
                    .contains("\"passedCases\" : 2")
                    .contains("ci-duplicate-suppressed")
                    .contains("safe-suggestion-preserved");
        }

        @Test
        void reportsNonZeroExitWhenExpectedFindingIsMissedOrFalsePositiveSurvives()
                throws Exception {
            List<StageEvalRunner.EvalCase> single =
                    StageEvalRunner.loadBundledCorpus().stream()
                            .filter(c -> "sql-injection-kept".equals(c.id()))
                            .toList();

            StageEvalRunner.SuiteSummary broken =
                    StageEvalRunner.evaluateSuite(
                            "deterministic",
                            single,
                            (evalCase, request, stages, status) ->
                                    new ReviewResult("dropped everything", "APPROVE", List.of()));

            assertThat(broken.allPassed()).isFalse();
            assertThat(broken.truePositiveRecall()).isZero();
            assertThat(broken.cases().get(0).failures())
                    .anyMatch(f -> f.contains("missing expected finding at src/UserRepo.java:11"));
        }
    }

    @Nested
    class ParseArgs {

        @Test
        void parsesLiveProviderModelAndEffortAndRejectsInvalidOptions() {
            StageEvalRunner.Options opts =
                    StageEvalRunner.parseArgs(
                            new String[] {
                                "--live", "--provider", "claude", "--model", "claude-sonnet-4-6"
                            });
            assertThat(opts.live()).isTrue();
            assertThat(opts.provider()).isEqualTo(ReviewProvider.CLAUDE);
            assertThat(opts.model()).isEqualTo("claude-sonnet-4-6");

            assertThat(
                            StageEvalRunner.parseArgs(new String[] {"--provider", "antigravity"})
                                    .provider())
                    .isEqualTo(ReviewProvider.ANTIGRAVITY);

            assertThatThrownBy(() -> StageEvalRunner.parseArgs(new String[] {"--provider", "nope"}))
                    .isInstanceOf(IllegalArgumentException.class);
            assertThatThrownBy(() -> StageEvalRunner.parseArgs(new String[] {"--bogus"}))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Nested
    class MaterializeDiffWorkspace {

        @Test
        void writesPostImageLinesAtHunkOffsetsAndCleansUp() throws Exception {
            String diff =
                    "diff --git a/src/BatchLoader.java b/src/BatchLoader.java\n"
                            + "index 1111111..2222222 100644\n"
                            + "--- a/src/BatchLoader.java\n"
                            + "+++ b/src/BatchLoader.java\n"
                            + "@@ -18,2 +18,3 @@ class BatchLoader {\n"
                            + "     void preloadAll(List<String> ids) {\n"
                            + "+        ids.forEach(id -> CompletableFuture.runAsync(() -> fetch(id)));\n"
                            + "     }\n";

            Path root = StageEvalRunner.materializeDiffWorkspace(diff);
            try {
                Path file = root.resolve("src/BatchLoader.java");
                assertThat(file).exists();
                List<String> lines = Files.readAllLines(file, StandardCharsets.UTF_8);
                assertThat(lines.get(16)).isEqualTo("class BatchLoader {");
                assertThat(lines.get(17)).isEqualTo("    void preloadAll(List<String> ids) {");
                assertThat(lines.get(18))
                        .isEqualTo(
                                "        ids.forEach(id -> CompletableFuture.runAsync(() -> fetch(id)));");
            } finally {
                StageEvalRunner.deleteWorkspace(root);
            }
            assertThat(root).doesNotExist();
        }
    }
}
