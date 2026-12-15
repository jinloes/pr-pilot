package com.jinloes.prpilot.review;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.jinloes.prpilot.model.PRReviewRequest;
import com.jinloes.prpilot.model.ReviewProvider;
import com.jinloes.prpilot.model.ReviewResult;
import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.commons.lang3.StringUtils;
import org.apache.commons.lang3.Strings;

/**
 * Stage-level replay seam over {@link ReviewPipelineService} for fast evaluation suites.
 *
 * <p>Allows callers (such as {@code review-benchmark}'s {@code stageEval} suite) to replay frozen
 * primary-pass JSON into the real post-primary pipeline stages — either fully deterministically
 * from recorded stage outputs or in hybrid mode where only single-turn downstream stages (critique,
 * rule-trigger selection, hygiene) hit a live provider without a 40-turn worktree exploration loop.
 */
public final class ReviewStageReplay {
    public static final String LIVE_CALL_STATUS = "Stage eval: calling live provider";

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Pattern RULE_NAME_HEADER =
            Pattern.compile("<review_rule>(?:\\RThe rule to apply:\\R)?\\s*name:\\s*([^\\r\\n]+)");
    private static final Pattern REVIEW_RULES_SECTION =
            Pattern.compile("(?s)<review_rules>(.*?)</review_rules>");
    private static final Pattern BATCH_RULE_NAME_LINE =
            Pattern.compile("(?m)^name:\\s*([^\\r\\n]+)");

    private ReviewStageReplay() {}

    /**
     * Frozen raw JSON responses for each pipeline stage. Blank/absent entries return empty JSON.
     */
    public record RecordedStages(
            String primaryRawJson,
            String critiqueRawJson,
            String hygieneRawJson,
            String ruleSelectionRawJson,
            Map<String, String> ruleAgentRawJson) {
        public RecordedStages {
            Objects.requireNonNull(primaryRawJson, "primaryRawJson");
            ruleAgentRawJson = ruleAgentRawJson == null ? Map.of() : Map.copyOf(ruleAgentRawJson);
        }
    }

    /** Runs the full post-primary pipeline deterministically using {@code stages}. */
    public static ReviewResult replayDeterministic(
            PRReviewRequest request,
            RecordedStages stages,
            boolean selfCritique,
            boolean supervisorEnabled,
            Consumer<String> onStatus)
            throws IOException, InterruptedException {
        Objects.requireNonNull(request, "request");
        Objects.requireNonNull(stages, "stages");
        Consumer<String> statusSink = onStatus != null ? onStatus : ignored -> {};
        ReviewProviderExecutor executor = new RecordedStageExecutor(stages);
        return new ReviewPipelineService(
                        executor, new ChunkedReviewService(), new ReviewCoverageAnalyzer())
                .review(request, false, selfCritique, supervisorEnabled, statusSink, null);
    }

    /**
     * Replays {@code frozenPrimaryRawJson} without calling a model for the primary pass, while
     * delegating downstream single-turn stages (critique, rule selection/agents, hygiene) to the
     * configured live {@code provider}.
     */
    public static ReviewResult replayWithLiveDownstreamStages(
            PRReviewRequest request,
            String frozenPrimaryRawJson,
            ReviewProvider provider,
            String model,
            String effort,
            File workingDir,
            boolean selfCritique,
            Consumer<String> onStatus)
            throws IOException, InterruptedException {
        return replayWithLiveDownstreamStages(
                request,
                frozenPrimaryRawJson,
                provider,
                model,
                effort,
                workingDir,
                selfCritique,
                true,
                onStatus);
    }

    /**
     * Replays {@code frozenPrimaryRawJson} without calling a model for the primary pass (or any
     * supervisor primary follow-up), while running anchor validation according to {@code
     * supervisorEnabled} and delegating downstream single-turn stages (critique, rule
     * selection/agents, hygiene) to the configured live {@code provider}.
     */
    public static ReviewResult replayWithLiveDownstreamStages(
            PRReviewRequest request,
            String frozenPrimaryRawJson,
            ReviewProvider provider,
            String model,
            String effort,
            File workingDir,
            boolean selfCritique,
            boolean supervisorEnabled,
            Consumer<String> onStatus)
            throws IOException, InterruptedException {
        Objects.requireNonNull(request, "request");
        Objects.requireNonNull(frozenPrimaryRawJson, "frozenPrimaryRawJson");
        Consumer<String> statusSink = onStatus != null ? onStatus : ignored -> {};
        ReviewProviderExecutor hybrid =
                new HybridStageExecutor(
                        frozenPrimaryRawJson,
                        liveProvider(provider, model, effort, workingDir),
                        statusSink,
                        ignored -> {});
        return new ReviewPipelineService(
                        hybrid, new ChunkedReviewService(), new ReviewCoverageAnalyzer())
                .review(request, false, selfCritique, supervisorEnabled, statusSink, null);
    }

    private static ReviewProviderExecutor liveProvider(
            ReviewProvider provider, String model, String effort, File workingDir) {
        Objects.requireNonNull(provider, "provider");
        String dir = workingDir != null ? workingDir.getAbsolutePath() : null;
        return switch (provider) {
            case COPILOT ->
                    new ReviewProviderExecutor.CopilotExecutor(
                            new CopilotService(dir),
                            StringUtils.defaultString(model),
                            StringUtils.defaultIfBlank(
                                    effort, CopilotService.DEFAULT_REASONING_EFFORT),
                            false,
                            null);
            case ANTIGRAVITY ->
                    new ReviewProviderExecutor.AntigravityExecutor(
                            new AntigravityService(dir), StringUtils.defaultString(model));
            case CLAUDE ->
                    new ReviewProviderExecutor.ClaudeExecutor(
                            new ClaudeService(dir), StringUtils.defaultString(model));
        };
    }

    public record StageCall(
            String stage, long elapsedMs, int promptBytes, List<String> rules, boolean succeeded) {}

    /** Validate the actual loader result before spending quota on a snapshot. */
    public static List<String> snapshotRuleNames(String directory) {
        return LocalReviewRules.load(directory, false).stream()
                .map(LocalReviewRules.Rule::name)
                .toList();
    }

    /** Benchmark only. Unlike downstream replay, this also executes the primary review. */
    public static ReviewResult measureReview(
            PRReviewRequest request,
            RecordedStages recorded,
            ReviewProvider provider,
            String model,
            String effort,
            File workingDir,
            boolean critique,
            boolean supervisor,
            Consumer<String> status,
            Consumer<StageCall> calls)
            throws IOException, InterruptedException {
        ReviewProviderExecutor delegate =
                recorded == null
                        ? liveProvider(provider, model, effort, workingDir)
                        : new RecordedStageExecutor(recorded);
        var measured = new HybridStageExecutor(null, delegate, status, calls);
        return new ReviewPipelineService(
                        measured, new ChunkedReviewService(), new ReviewCoverageAnalyzer())
                .review(request, false, critique, supervisor, status, null);
    }

    static ReviewPassResult parseFrozenPrimary(PRReviewRequest request, String primaryRawJson)
            throws IOException {
        InspectionManifest manifest = InspectionManifest.fromDiff(request.getDiff());
        return ReviewPassParser.parse(
                primaryRawJson, manifest, null, ReviewResultParser.maxComments(request));
    }

    static String extractRuleName(String prompt) {
        Matcher matcher = RULE_NAME_HEADER.matcher(StringUtils.defaultString(prompt));
        return matcher.find() ? matcher.group(1).strip() : "";
    }

    static List<String> extractBatchRuleNames(String prompt) {
        Matcher section = REVIEW_RULES_SECTION.matcher(StringUtils.defaultString(prompt));
        if (!section.find()) {
            return List.of();
        }
        List<String> names = new ArrayList<>();
        Matcher line = BATCH_RULE_NAME_LINE.matcher(section.group(1));
        while (line.find()) {
            String candidate = line.group(1).strip();
            if (!candidate.isEmpty()) {
                names.add(candidate);
            }
        }
        return List.copyOf(names);
    }

    private static boolean isDownstreamStagePrompt(String prompt) {
        String text = StringUtils.defaultString(prompt);
        return text.startsWith(ReviewCritiquePrompts.CRITIQUE_PREAMBLE)
                || text.startsWith(ReviewHygienePrompts.HYGIENE_PREAMBLE)
                || text.startsWith(ReviewRulePrompts.RULE_SELECTION_PREAMBLE)
                || text.startsWith(ReviewRulePrompts.RULE_REVIEW_PREAMBLE)
                || text.startsWith(ReviewRulePrompts.RULE_BATCH_REVIEW_PREAMBLE);
    }

    private static String emptyReviewJson(String verdict) throws IOException {
        ObjectNode root = JSON.createObjectNode();
        root.put("summary", "");
        root.put("verdict", verdict);
        root.putArray("lineComments");
        return JSON.writeValueAsString(root);
    }

    private static String emptySelectionJson() throws IOException {
        ObjectNode root = JSON.createObjectNode();
        ArrayNode triggered = root.putArray("triggered");
        // Keep empty array explicit via Jackson tree serialization.
        assert triggered.isEmpty();
        return JSON.writeValueAsString(root);
    }

    private static final class RecordedStageExecutor implements ReviewProviderExecutor {
        private final RecordedStages stages;

        private RecordedStageExecutor(RecordedStages stages) {
            this.stages = stages;
        }

        @Override
        public ReviewPassResult primary(
                PRReviewRequest request,
                Consumer<String> onStatus,
                BiConsumer<String, String> onChunk)
                throws IOException {
            return parseFrozenPrimary(request, stages.primaryRawJson());
        }

        @Override
        public String complete(
                String prompt,
                long timeoutMillis,
                boolean allowReadTools,
                boolean allowMcp,
                Consumer<String> onStatus)
                throws IOException {
            if (prompt.startsWith(ReviewCritiquePrompts.CRITIQUE_PREAMBLE)) {
                return StringUtils.isNotBlank(stages.critiqueRawJson())
                        ? stages.critiqueRawJson()
                        : stages.primaryRawJson();
            }
            if (prompt.startsWith(ReviewHygienePrompts.HYGIENE_PREAMBLE)) {
                return StringUtils.isNotBlank(stages.hygieneRawJson())
                        ? stages.hygieneRawJson()
                        : emptyReviewJson("APPROVE");
            }
            if (prompt.startsWith(ReviewRulePrompts.RULE_SELECTION_PREAMBLE)) {
                return StringUtils.isNotBlank(stages.ruleSelectionRawJson())
                        ? stages.ruleSelectionRawJson()
                        : emptySelectionJson();
            }
            if (prompt.startsWith(ReviewRulePrompts.RULE_REVIEW_PREAMBLE)) {
                String ruleName = extractRuleName(prompt);
                String configured = stages.ruleAgentRawJson().get(ruleName);
                return StringUtils.isNotBlank(configured) ? configured : emptyReviewJson("COMMENT");
            }
            if (prompt.startsWith(ReviewRulePrompts.RULE_BATCH_REVIEW_PREAMBLE)) {
                return mergedBatchRuleJson(extractBatchRuleNames(prompt));
            }
            return emptyReviewJson("COMMENT");
        }

        private String mergedBatchRuleJson(List<String> ruleNames) throws IOException {
            ObjectNode root = JSON.createObjectNode();
            root.put("summary", "");
            root.put("verdict", "COMMENT");
            ArrayNode mergedComments = root.putArray("lineComments");
            for (String ruleName : ruleNames) {
                String configured = stages.ruleAgentRawJson().get(ruleName);
                if (StringUtils.isBlank(configured)) {
                    continue;
                }
                JsonNode parsed = JSON.readTree(configured);
                JsonNode comments = parsed.get("lineComments");
                if (comments != null && comments.isArray()) {
                    for (JsonNode item : comments) {
                        if (!item.isObject()) {
                            continue;
                        }
                        ObjectNode copy = item.deepCopy();
                        String rationale = copy.path("rationale").asText("");
                        String tag = "(rule: " + ruleName + ")";
                        if (!Strings.CI.contains(rationale, tag)) {
                            copy.put(
                                    "rationale", rationale.isBlank() ? tag : rationale + " " + tag);
                        }
                        mergedComments.add(copy);
                    }
                }
            }
            return JSON.writeValueAsString(root);
        }

        @Override
        public void checkCancelled() {
            // In-memory deterministic replay cannot block on external I/O.
        }

        @Override
        public String displayModel() {
            return "recorded-stage-fixture";
        }
    }

    private static final class HybridStageExecutor implements ReviewProviderExecutor {
        private final String frozenPrimaryRawJson;
        private final ReviewProviderExecutor liveDelegate;
        private final Consumer<String> status;
        private final Consumer<StageCall> calls;

        private HybridStageExecutor(
                String frozenPrimaryRawJson,
                ReviewProviderExecutor liveDelegate,
                Consumer<String> status,
                Consumer<StageCall> calls) {
            this.frozenPrimaryRawJson = frozenPrimaryRawJson;
            this.liveDelegate = liveDelegate;
            this.status = status;
            this.calls = calls;
        }

        @Override
        public ReviewPassResult primary(
                PRReviewRequest request,
                Consumer<String> onStatus,
                BiConsumer<String, String> onChunk)
                throws IOException, InterruptedException {
            if (frozenPrimaryRawJson != null)
                return parseFrozenPrimary(request, frozenPrimaryRawJson);
            int bytes = ReviewPrompts.buildPrompt(request).getBytes(StandardCharsets.UTF_8).length;
            long start = System.nanoTime();
            boolean success = false;
            try {
                var result = liveDelegate.primary(request, onStatus, onChunk);
                success = true;
                return result;
            } finally {
                calls.accept(
                        new StageCall(
                                "primary",
                                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start),
                                bytes,
                                List.of(),
                                success));
            }
        }

        @Override
        public String complete(
                String prompt,
                long timeoutMillis,
                boolean allowReadTools,
                boolean allowMcp,
                Consumer<String> onStatus)
                throws IOException, InterruptedException {
            if (frozenPrimaryRawJson != null && !isDownstreamStagePrompt(prompt)) {
                return emptyReviewJson("COMMENT");
            }
            if (frozenPrimaryRawJson != null) status.accept(LIVE_CALL_STATUS);
            String stage = "supervision";
            List<String> rules = List.of();
            if (prompt.startsWith(ReviewRulePrompts.RULE_SELECTION_PREAMBLE)) stage = "selection";
            else if (prompt.startsWith(ReviewCritiquePrompts.CRITIQUE_PREAMBLE)) stage = "critique";
            else if (prompt.startsWith(ReviewHygienePrompts.HYGIENE_PREAMBLE)) stage = "hygiene";
            else if (prompt.startsWith(ReviewRulePrompts.RULE_BATCH_REVIEW_PREAMBLE)) {
                stage = "rules";
                rules = extractBatchRuleNames(prompt);
            } else if (prompt.startsWith(ReviewRulePrompts.RULE_REVIEW_PREAMBLE)) {
                stage = "rules";
                rules = List.of(extractRuleName(prompt));
            }
            long start = System.nanoTime();
            boolean success = false;
            try {
                String result =
                        liveDelegate.complete(
                                prompt, timeoutMillis, allowReadTools, allowMcp, onStatus);
                success = true;
                return result;
            } finally {
                calls.accept(
                        new StageCall(
                                stage,
                                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start),
                                prompt.getBytes(StandardCharsets.UTF_8).length,
                                rules,
                                success));
            }
        }

        @Override
        public void checkCancelled() throws InterruptedException {
            liveDelegate.checkCancelled();
        }

        @Override
        public File projectDir() {
            return liveDelegate.projectDir();
        }

        @Override
        public String displayModel() {
            return liveDelegate.displayModel();
        }

        @Override
        public Closeable openSessionScope() {
            return liveDelegate.openSessionScope();
        }

        @SuppressWarnings("unused")
        List<String> loadedBuiltInRules() {
            return LocalReviewRules.load(null, true).stream()
                    .map(LocalReviewRules.Rule::name)
                    .toList();
        }
    }
}
