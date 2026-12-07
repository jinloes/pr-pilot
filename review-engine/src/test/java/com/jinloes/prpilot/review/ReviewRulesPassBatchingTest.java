package com.jinloes.prpilot.review;

import static com.jinloes.prpilot.review.ReviewPipelineTestSupport.JSON;
import static com.jinloes.prpilot.review.ReviewPipelineTestSupport.oneRiskyHunk;
import static com.jinloes.prpilot.review.ReviewPipelineTestSupport.ruleNames;
import static org.assertj.core.api.Assertions.assertThat;

import com.jinloes.prpilot.model.LineComment;
import com.jinloes.prpilot.model.PRReviewRequest;
import com.jinloes.prpilot.model.PullRequest;
import com.jinloes.prpilot.model.ReviewResult;
import com.jinloes.prpilot.review.LocalReviewRules.Rule;
import com.jinloes.prpilot.review.ReviewPipelineTestSupport.FakeProvider;
import java.io.IOException;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

class ReviewRulesPassBatchingTest {
    private static final Rule GATED =
            new Rule("gated", "gated.yaml", "Checks retries", "Touches retry code", "Check retry.");
    private static final Rule OTHER =
            new Rule("other", "other.yaml", "Checks caching", "Touches a cache", "Check caches.");
    private static final Rule TEAM = new Rule("team.md", "team.md", null, null, "Prefer Optional.");

    private final FakeProvider provider = new FakeProvider();
    private final List<String> statuses = new CopyOnWriteArrayList<>();

    private ReviewResult run(List<Rule> rules) throws Exception {
        PullRequest pr =
                new PullRequest(
                        "Retry payments",
                        "https://example.test/pr/1",
                        "acme",
                        "repo",
                        1,
                        "Adds a retry loop.",
                        "author",
                        "",
                        false);
        PRReviewRequest request = PRReviewRequest.builder(pr, oneRiskyHunk()).build();
        ReviewRulesPass pass = new ReviewRulesPass(provider, provider::checkCancelled);
        return pass.run(
                rules,
                request,
                request,
                InspectionManifest.fromDiff(request.getDiff()),
                statuses::add);
    }

    private static String finding(String file, int line, String rationale) throws IOException {
        Map<String, Object> comment = new HashMap<>();
        comment.put("file", file);
        comment.put("line", line);
        comment.put("type", "issue");
        comment.put("severity", "major");
        comment.put("category", "correctness");
        comment.put("confidence", "high");
        comment.put("body", "Rule finding at " + line + ".");
        if (rationale != null) comment.put("rationale", rationale);
        return JSON.writeValueAsString(
                Map.of("summary", "rule", "verdict", "COMMENT", "lineComments", List.of(comment)));
    }

    private static String triggeredJson(String... names) throws Exception {
        return JSON.writeValueAsString(Map.of("triggered", List.of(names)));
    }

    @Nested
    class StructuredBatching {
        @Test
        void batchesConsecutiveStructuredRulesUpToThreePerAgentAndAttributesFindings()
                throws Exception {
            Rule r1 = new Rule("s1", "s1.yaml", "d1", "t1", "Body 1.");
            Rule r2 = new Rule("s2", "s2.yaml", "d2", "t2", "Body 2.");
            Rule r3 = new Rule("s3", "s3.yaml", "d3", "t3", "Body 3.");
            Rule r4 = new Rule("s4", "s4.yaml", "d4", "t4", "Body 4.");
            provider.ruleSelectionCompletions.add(triggeredJson("s1", "s2", "s3", "s4"));
            provider.ruleScripts.put("s2", prompt -> finding("src/Api.java", 1, "Cache stale."));
            provider.ruleScripts.put("s4", prompt -> finding("src/Api.java", 1, "Fourth rule."));

            ReviewResult result = run(List.of(r1, r2, r3, r4));

            assertThat(provider.ruleCalls).hasSize(2);
            assertThat(provider.ruleCalls.stream().map(call -> ruleNames(call.prompt())).toList())
                    .containsExactlyInAnyOrder(List.of("s1", "s2", "s3"), List.of("s4"));
            assertThat(result.getLineComments())
                    .extracting(LineComment::getRationale)
                    .containsExactly("Cache stale. (rule: s2)", "Fourth rule. (rule: s4)");
            assertThat(statuses)
                    .contains(
                            "Rule s1 found 0 findings",
                            "Rule s2 found 1 finding",
                            "Rule s3 found 0 findings",
                            "Rule s4 found 1 finding");
        }

        @Test
        void keepsUnstructuredRulesIsolatedBetweenStructuredBatches() throws Exception {
            Rule r1 = new Rule("s1", "s1.yaml", "d1", "t1", "Body 1.");
            Rule r2 = new Rule("s2", "s2.yaml", "d2", "t2", "Body 2.");
            Rule r3 = new Rule("s3", "s3.yaml", "d3", "t3", "Body 3.");
            provider.ruleSelectionCompletions.add(triggeredJson("s1", "s2", "s3"));

            run(List.of(r1, r2, TEAM, r3));

            assertThat(provider.ruleCalls).hasSize(3);
            assertThat(provider.ruleCalls.stream().map(call -> ruleNames(call.prompt())).toList())
                    .containsExactlyInAnyOrder(
                            List.of("s1", "s2"), List.of("team.md"), List.of("s3"));
        }

        @Test
        void resolvesBatchRuleTagsAndFallsBackWhenUntagged() {
            List<Rule> batch = List.of(GATED, OTHER);
            assertThat(ReviewRulesPass.resolveBatchRuleName("Stale entry (rule: other)", batch))
                    .isEqualTo("other");
            assertThat(ReviewRulesPass.resolveBatchRuleName("rule: OTHER", batch))
                    .isEqualTo("other");
            assertThat(ReviewRulesPass.resolveBatchRuleName("Violates other check.", batch))
                    .isEqualTo("other");
            assertThat(ReviewRulesPass.resolveBatchRuleName("Untagged rationale.", batch))
                    .isEqualTo("gated");
            assertThat(ReviewRulesPass.stripTrailingRuleTag("Stale entry (rule: other)"))
                    .isEqualTo("Stale entry");

            Rule stateRule =
                    new Rule(
                            "state-published-before-yield",
                            "state-published-before-yield.yaml",
                            "Catches shared state published before async yield.",
                            "Touches async yields",
                            "Check shared state before await.");
            Rule fanoutRule =
                    new Rule(
                            "unbounded-fanout",
                            "unbounded-fanout.yaml",
                            "Catches unbounded per-element async fan-out.",
                            "Touches loops",
                            "Check unbounded runAsync fan-out saturating thread pools.");
            assertThat(
                            ReviewRulesPass.resolveBatchRuleName(
                                    "Unbounded per-element async submission",
                                    "Unbounded runAsync fan-out over ids can saturate pool.",
                                    List.of(stateRule, fanoutRule)))
                    .isEqualTo("unbounded-fanout");
        }

        @Test
        void aFailedStructuredBatchReportsEachRuleAndContinues() throws Exception {
            provider.ruleSelectionCompletions.add(triggeredJson("gated", "other"));
            provider.ruleScripts.put(
                    "gated",
                    prompt -> {
                        throw new IOException("batch crashed");
                    });
            provider.ruleScripts.put("team.md", prompt -> finding("src/Api.java", 1, "Why."));

            ReviewResult result = run(List.of(GATED, OTHER, TEAM));

            assertThat(statuses)
                    .contains(
                            "Rule gated failed; continuing",
                            "Rule other failed; continuing",
                            "Rule team.md found 1 finding");
            assertThat(result.getLineComments()).hasSize(1);
        }
    }
}
