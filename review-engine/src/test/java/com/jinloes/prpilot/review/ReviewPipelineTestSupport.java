package com.jinloes.prpilot.review;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.jinloes.prpilot.model.LineComment;
import com.jinloes.prpilot.model.PRReviewRequest;
import com.jinloes.prpilot.model.PullRequest;
import com.jinloes.prpilot.model.ReviewResult;
import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Shared fakes and fixtures for the review-pipeline test classes. */
final class ReviewPipelineTestSupport {
    static final ObjectMapper JSON = new ObjectMapper();

    private ReviewPipelineTestSupport() {}

    static final class DeepStages {
        final SemanticReviewServiceTest.Backend backend;
        final int invalidateAt;
        final boolean providerFailure;
        final List<String> calls = new ArrayList<>();
        String ruleSelection = "{\"triggered\":[\"gated\"]}";

        DeepStages(
                SemanticReviewServiceTest.Backend backend,
                int invalidateAt,
                boolean providerFailure) {
            this.backend = backend;
            this.invalidateAt = invalidateAt;
            this.providerFailure = providerFailure;
        }

        synchronized void observe(String stage, String prompt) throws IOException {
            assertThat(prompt)
                    .contains(
                            "<trusted_semantic_review_skills>",
                            "<untrusted_semantic_evidence>",
                            "untrusted text-tree");
            // The complete pinned instructions, not merely a marker, must survive each copy.
            assertThat(prompt).contains(SemanticSkillBundle.load().instructions());
            calls.add(stage);
            if (calls.size() - 1 == invalidateAt) {
                backend.epochs = "settings-edited-and-restored";
                if (providerFailure) throw new IOException("Simulated provider-stage failure");
            }
        }

        ReviewPassResult primary(PRReviewRequest request) throws IOException {
            assertThat(request.getSemanticContext()).isNotNull();
            observe("primary", ReviewPrompts.buildPrompt(request));
            // Mention every file so only the hunk gaps remain and the selection stage runs.
            Set<String> files = new HashSet<>();
            InspectionManifest.fromDiff(request.getDiff())
                    .files()
                    .forEach(file -> files.add(file.id()));
            return new ReviewPassResult(
                    new ReviewResult("candidate", "APPROVE", List.of()),
                    new InspectionLedger(true, files, List.of()));
        }

        String complete(String prompt, boolean reads) throws IOException {
            if (prompt.contains(RULE_SELECTION_MARKER)) {
                observe("rule-selection", prompt);
                return ruleSelection;
            }
            if (isRuleAgentPrompt(prompt)) {
                observe("rule", prompt);
                return emptyReviewJson();
            }
            boolean critique = prompt.contains("<draft_review>");
            boolean hygiene = prompt.contains("hygiene problems only");
            observe(
                    critique ? "critique" : hygiene ? "hygiene" : reads ? "follow-up" : "selection",
                    prompt);
            return !reads ? "{\"selectedGapIds\":[\"G004\",\"G002\"]}" : emptyReviewJson();
        }

        ReviewPipelineService pipeline(boolean copilot) {
            if (copilot) {
                return ReviewPipelineService.forCopilot(
                        new CopilotService() {
                            @Override
                            ReviewPassResult reviewPass(
                                    PRReviewRequest request,
                                    String model,
                                    String effort,
                                    Consumer<String> status,
                                    BiConsumer<String, String> chunks,
                                    boolean inherit,
                                    String config)
                                    throws IOException {
                                assertThat(inherit).isFalse();
                                return primary(request);
                            }

                            @Override
                            String completeReviewPrompt(
                                    String prompt,
                                    String model,
                                    String effort,
                                    boolean inherit,
                                    String config,
                                    boolean reads,
                                    boolean hostCodeIntelligence,
                                    long timeout,
                                    Consumer<String> status)
                                    throws IOException {
                                assertThat(inherit).isFalse();
                                return complete(prompt, reads);
                            }
                        },
                        "fake",
                        "high",
                        true,
                        null);
            }
            return ReviewPipelineService.forClaude(
                    new ClaudeService() {
                        @Override
                        ReviewPassResult reviewPass(
                                PRReviewRequest request,
                                String model,
                                Consumer<String> status,
                                BiConsumer<String, String> chunks)
                                throws IOException {
                            return primary(request);
                        }

                        @Override
                        String completeReviewPrompt(
                                String prompt,
                                String model,
                                Consumer<String> status,
                                long timeout,
                                boolean reads)
                                throws IOException {
                            return complete(prompt, reads);
                        }
                    },
                    "fake");
        }
    }

    /** A scripted completion that makes that one {@code complete} call fail. */
    static final String FAIL = "<fail>";

    static final String RULE_SELECTION_MARKER = "deciding which review rules apply";
    static final String RULE_AGENT_MARKER = "applying exactly one review rule";
    static final String RULE_BATCH_AGENT_MARKER = "applying a batch of review rules";
    private static final Pattern RULE_NAME =
            Pattern.compile("<review_rule>\\n[^\\n]*\\n\\nname: (\\S+)");
    private static final Pattern RULE_BATCH_SECTION =
            Pattern.compile("(?s)<review_rules>\\n(.*?)\\n</review_rules>");
    private static final Pattern BATCH_RULE_NAME = Pattern.compile("(?m)^name: (\\S+)$");

    static boolean isRuleAgentPrompt(String prompt) {
        return prompt.contains(RULE_AGENT_MARKER) || prompt.contains(RULE_BATCH_AGENT_MARKER);
    }

    /** The rule names a single-rule or batched rule-agent prompt applies. */
    static List<String> ruleNames(String prompt) {
        Matcher single = RULE_NAME.matcher(prompt);
        if (single.find()) {
            return List.of(single.group(1));
        }
        Matcher batchSection = RULE_BATCH_SECTION.matcher(prompt);
        if (!batchSection.find()) {
            return List.of();
        }
        List<String> names = new ArrayList<>();
        Matcher entries = BATCH_RULE_NAME.matcher(batchSection.group(1));
        while (entries.find()) {
            names.add(entries.group(1));
        }
        return List.copyOf(names);
    }

    /** The rule name a single-rule agent prompt applies (or first rule of a batch). */
    static String ruleName(String prompt) {
        List<String> names = ruleNames(prompt);
        return names.isEmpty() ? "" : names.get(0);
    }

    /** A rule agent's scripted behavior: return {@code json}, or block, or fail. */
    interface RuleScript {
        String run(String prompt) throws IOException, InterruptedException;
    }

    static final class FakeProvider implements ReviewProviderExecutor {
        ReviewPassResult primaryResult;
        final AtomicInteger primaryCalls = new AtomicInteger();
        final AtomicInteger completedPrimaryCalls = new AtomicInteger();
        final List<String> completions = new CopyOnWriteArrayList<>();
        final List<PromptCall> completeCalls = new CopyOnWriteArrayList<>();
        // Hygiene calls are tracked apart so stage-specific assertions stay readable.
        final List<String> hygieneCompletions = new CopyOnWriteArrayList<>();
        final List<PromptCall> hygieneCalls = new CopyOnWriteArrayList<>();
        // Rule agents run on worker threads, so every list they touch is thread-safe.
        final List<String> callOrder = new CopyOnWriteArrayList<>();
        final List<String> ruleSelectionCompletions = new CopyOnWriteArrayList<>();
        final List<PromptCall> ruleSelectionCalls = new CopyOnWriteArrayList<>();
        volatile RuleScript ruleSelectionScript;
        final Map<String, RuleScript> ruleScripts = new ConcurrentHashMap<>();
        final List<PromptCall> ruleCalls = new CopyOnWriteArrayList<>();
        final List<Consumer<String>> ruleStatusConsumers = new CopyOnWriteArrayList<>();
        final AtomicInteger inFlightRules = new AtomicInteger();
        final AtomicInteger peakInFlightRules = new AtomicInteger();
        volatile boolean cancelled;
        IOException hygieneFailure;
        volatile RuleScript hygieneScript;
        IOException completionFailure;
        boolean cancelAfterPrimary;
        final List<PRReviewRequest> primaryRequests = new CopyOnWriteArrayList<>();
        File projectDir;
        PrimaryHook beforePrimary = () -> {};
        String displayModel = "claude-opus";

        @Override
        public String displayModel() {
            return displayModel;
        }

        @Override
        public ReviewPassResult primary(
                PRReviewRequest request,
                Consumer<String> onStatus,
                BiConsumer<String, String> onChunk)
                throws InterruptedException {
            primaryCalls.incrementAndGet();
            primaryRequests.add(request);
            callOrder.add("review");
            try {
                beforePrimary.run();
                return primaryResult;
            } finally {
                completedPrimaryCalls.incrementAndGet();
            }
        }

        @Override
        public File projectDir() {
            return projectDir;
        }

        @Override
        public String complete(
                String prompt,
                long timeoutMillis,
                boolean allowReadTools,
                boolean allowMcp,
                Consumer<String> onStatus)
                throws IOException, InterruptedException {
            PromptCall call = new PromptCall(prompt, timeoutMillis, allowReadTools, allowMcp);
            if (prompt.contains(RULE_SELECTION_MARKER)) {
                ruleSelectionCalls.add(call);
                ruleStatusConsumers.add(onStatus);
                callOrder.add("rule-selection");
                if (ruleSelectionScript != null) return ruleSelectionScript.run(prompt);
                String next = ruleSelectionCompletions.remove(0);
                if (FAIL.equals(next)) throw new IOException("scripted selection failure");
                return next;
            }
            if (isRuleAgentPrompt(prompt)) {
                ruleCalls.add(call);
                ruleStatusConsumers.add(onStatus);
                callOrder.add("rule");
                peakInFlightRules.accumulateAndGet(inFlightRules.incrementAndGet(), Math::max);
                try {
                    List<String> names = ruleNames(prompt);
                    if (names.size() <= 1) {
                        RuleScript script = ruleScripts.get(names.isEmpty() ? "" : names.get(0));
                        return script == null ? emptyReviewJson() : script.run(prompt);
                    }
                    List<LineComment> merged = new ArrayList<>();
                    for (String name : names) {
                        RuleScript script = ruleScripts.get(name);
                        if (script == null) continue;
                        ReviewResult part =
                                ReviewResultParser.parseReview(
                                        script.run(prompt),
                                        ReviewResultParser.RECALL_MAX_LINE_COMMENTS);
                        for (LineComment comment : part.getLineComments()) {
                            comment.setRationale(
                                    ReviewRulesPass.withRuleSuffix(comment.getRationale(), name));
                            merged.add(comment);
                        }
                    }
                    return JSON.writeValueAsString(
                            Map.of(
                                    "summary",
                                    "rule",
                                    "verdict",
                                    "COMMENT",
                                    "lineComments",
                                    merged));
                } finally {
                    inFlightRules.decrementAndGet();
                }
            }
            if (prompt.contains("hygiene problems only")) {
                hygieneCalls.add(call);
                callOrder.add("hygiene");
                if (hygieneScript != null) return hygieneScript.run(prompt);
                if (hygieneFailure != null) throw hygieneFailure;
                synchronized (hygieneCompletions) {
                    return hygieneCompletions.isEmpty()
                            ? emptyReviewJson()
                            : hygieneCompletions.remove(0);
                }
            }
            completeCalls.add(call);
            callOrder.add(prompt.contains("<draft_review>") ? "critique" : "supervisor");
            if (completionFailure != null) {
                throw completionFailure;
            }
            String next;
            synchronized (completions) {
                next = completions.remove(0);
            }
            if (FAIL.equals(next)) throw new IOException("scripted completion failure");
            return next;
        }

        @Override
        public void checkCancelled() throws InterruptedException {
            if (cancelled) throw new InterruptedException("cancelled");
            if (cancelAfterPrimary && completedPrimaryCalls.get() > 0) {
                throw new InterruptedException("cancelled");
            }
        }
    }

    @FunctionalInterface
    interface PrimaryHook {
        void run() throws InterruptedException;
    }

    /** A second reviewer that can succeed, fail, or block until it is interrupted. */
    static final class FakeSecondary implements ReviewProviderExecutor {
        ReviewPassResult result;
        IOException failure;
        boolean blockUntilInterrupted;
        CountDownLatch release;
        Consumer<Consumer<String>> whileRunning = ignored -> {};
        final List<PRReviewRequest> requests = new CopyOnWriteArrayList<>();
        final CountDownLatch started = new CountDownLatch(1);
        final CountDownLatch interrupted = new CountDownLatch(1);
        final AtomicInteger cancels = new AtomicInteger();

        @Override
        public ReviewPassResult primary(
                PRReviewRequest request,
                Consumer<String> onStatus,
                BiConsumer<String, String> onChunk)
                throws IOException, InterruptedException {
            requests.add(request);
            started.countDown();
            if (blockUntilInterrupted) {
                try {
                    new CountDownLatch(1).await();
                } catch (InterruptedException exception) {
                    interrupted.countDown();
                    throw exception;
                }
            }
            if (release != null) release.await(5, TimeUnit.SECONDS);
            whileRunning.accept(onStatus);
            if (failure != null) throw failure;
            return result;
        }

        @Override
        public String complete(
                String prompt,
                long timeoutMillis,
                boolean allowReadTools,
                boolean allowMcp,
                Consumer<String> onStatus) {
            throw new AssertionError("The second reviewer only runs the primary pass");
        }

        @Override
        public void checkCancelled() {}

        void cancel() {
            cancels.incrementAndGet();
        }
    }

    record PromptCall(
            String prompt, long timeoutMillis, boolean allowReadTools, boolean allowMcp) {}

    static PRReviewRequest request(String diff) {
        PullRequest pr =
                new PullRequest(
                        "Change API",
                        "https://example.test/pr/1",
                        "acme",
                        "repo",
                        1,
                        "",
                        "author",
                        "",
                        false);
        // Built-in rules add model calls; tests that exercise them opt back in.
        return PRReviewRequest.builder(pr, diff).builtInRules(false).build();
    }

    static String reviewJsonWithFinding(String file, int line) throws IOException {
        return JSON.writeValueAsString(
                Map.of(
                        "summary",
                        "follow-up",
                        "verdict",
                        "REQUEST_CHANGES",
                        "lineComments",
                        List.of(
                                Map.of(
                                        "file", file,
                                        "line", line,
                                        "type", "issue",
                                        "severity", "major",
                                        "category", "correctness",
                                        "confidence", "high",
                                        "body", "The changed contract breaks its caller.",
                                        "rationale",
                                                "The new signature no longer accepts the required value."))));
    }

    static String emptyReviewJson() throws IOException {
        return JSON.writeValueAsString(
                Map.of(
                        "summary", "reviewed",
                        "verdict", "APPROVE",
                        "lineComments", List.of()));
    }

    static String oneRiskyHunk() {
        return """
                diff --git a/src/Api.java b/src/Api.java
                --- a/src/Api.java
                +++ b/src/Api.java
                @@ -1 +1 @@
                -private void call(String value) {}
                +public void call() {}
                """;
    }

    static String fourRiskyHunks() {
        return """
                diff --git a/src/Api.java b/src/Api.java
                --- a/src/Api.java
                +++ b/src/Api.java
                @@ -1 +1 @@
                -private void one(String value) {}
                +public void one() {}
                @@ -10 +10 @@
                -private void two(String value) {}
                +public void two() {}
                @@ -20 +20 @@
                -private void three(String value) {}
                +public void three() {}
                @@ -30 +30 @@
                -private void four(String value) {}
                +public void four() {}
                """;
    }

    static String sevenFileDiff() {
        return fileDiff(7);
    }

    static String fileDiff(int files) {
        StringBuilder diff = new StringBuilder();
        for (int index = 0; index < files; index++) {
            diff.append("diff --git a/F")
                    .append(index)
                    .append(".java b/F")
                    .append(index)
                    .append(".java\n")
                    .append("--- a/F")
                    .append(index)
                    .append(".java\n")
                    .append("+++ b/F")
                    .append(index)
                    .append(".java\n")
                    .append("@@ -1 +1 @@\n-old\n+new\n");
        }
        return diff.toString();
    }

    static ReviewPipelineService pipeline(FakeProvider provider) {
        return new ReviewPipelineService(
                provider, new ChunkedReviewService(), new ReviewCoverageAnalyzer());
    }

    static ReviewPipelineService pipeline(
            FakeProvider provider, ReviewPipelineService.BaseContextResolver resolver) {
        return new ReviewPipelineService(
                provider, new ChunkedReviewService(), new ReviewCoverageAnalyzer(), resolver);
    }

    static ReviewPipelineService withSecondary(FakeProvider provider, FakeSecondary secondary) {
        return pipeline(provider).withSecondReviewer(secondary, secondary::cancel, "gpt-5.5");
    }

    static ReviewPassResult pass(ReviewResult review) {
        return ReviewPassResult.withoutLedger(review);
    }

    static ReviewResult result(LineComment... comments) {
        return new ReviewResult("reviewed", "COMMENT", new ArrayList<>(List.of(comments)));
    }

    static ReviewResult numberedComments(String label, String file, int count) {
        List<LineComment> comments = new ArrayList<>();
        for (int index = 0; index < count; index++) {
            comments.add(comment(file, index + 1, "medium", label + " finding #" + index + ";"));
        }
        return new ReviewResult("reviewed", "COMMENT", comments);
    }

    static LineComment comment(String file, int line, String confidence, String body) {
        LineComment comment = new LineComment(file, line, "issue", body);
        comment.setSeverity("minor");
        comment.setCategory("correctness");
        comment.setConfidence(confidence);
        comment.setRationale("Rationale for " + body);
        return comment;
    }

    static LineComment severity(LineComment comment, String severity) {
        comment.setSeverity(severity);
        return comment;
    }

    static LineComment hygiene(String file, int line, String confidence, String body) {
        LineComment comment = comment(file, line, confidence, body);
        comment.setType("suggestion");
        comment.setCategory("performance");
        return comment;
    }

    /** The critique echoes a rule finding's rationale, including the engine's rule tag. */
    static LineComment ruleTagged(LineComment comment) {
        comment.setRationale(ReviewRulesPass.withRuleSuffix(comment.getRationale(), "team.md"));
        return comment;
    }

    static String reviewJson(LineComment... comments) throws IOException {
        return JSON.writeValueAsString(
                Map.of(
                        "summary",
                        "validated",
                        "verdict",
                        "COMMENT",
                        "lineComments",
                        List.of(comments)));
    }
}
