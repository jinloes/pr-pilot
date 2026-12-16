package com.jinloes.prpilot.review;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.jinloes.prpilot.benchmark.StageEvalRunner;
import com.jinloes.prpilot.model.ChatContext;
import com.jinloes.prpilot.model.ChatMessage;
import com.jinloes.prpilot.model.DiffCoverage;
import com.jinloes.prpilot.model.LineComment;
import com.jinloes.prpilot.model.PRReviewRequest;
import com.jinloes.prpilot.model.PullRequest;
import com.jinloes.prpilot.model.ReviewProvider;
import com.jinloes.prpilot.model.ReviewResult;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.apache.commons.lang3.ArrayUtils;

/**
 * Benchmark-only access to the engine's package-private builders. No answer keys in worker input.
 */
public final class ContractTrial {
    private ContractTrial() {}

    record Input(
            String id,
            String family,
            String diff,
            String question,
            String attachment,
            LineComment draft,
            boolean incompleteScan,
            boolean corroborated,
            List<String> rules) {}

    record Config(
            boolean live,
            ReviewProvider provider,
            String model,
            String effort,
            String rules,
            List<Input> cases) {}

    record Output(
            String id,
            String prompt,
            String response,
            long elapsedMs,
            String error,
            String transport) {}

    public static void main(String[] args) throws Exception {
        ObjectMapper json = new ObjectMapper();
        Config config = json.readValue(Path.of(args[0]).toFile(), Config.class);
        if (config.live()
                && (config.provider() == null
                        || !pinned(config.model())
                        || System.getenv("CI") != null)) {
            throw new IllegalArgumentException("Live trials require a local, pinned provider");
        }
        var rules = LocalReviewRules.load(config.rules(), false);
        List<Output> results = new ArrayList<>();
        for (Input input : config.cases()) {
            String prompt = assemble(input, rules);
            results.add(
                    config.live()
                            ? measure(config, input, prompt)
                            : new Output(input.id(), prompt, null, 0, null, null));
        }
        // Windows stdout can use the legacy console code page even with a UTF-8 default charset.
        System.out.write(json.writeValueAsBytes(results));
        System.out.flush();
    }

    static boolean pinned(String model) {
        return model != null
                && model.matches("(?i)[a-z0-9][a-z0-9._:/-]*")
                && !model.matches("(?i)(?:.*[:/._-])?(auto|default|latest)");
    }

    static String assemble(Input input, List<LocalReviewRules.Rule> rules)
            throws IOException, InterruptedException {
        var pr =
                new PullRequest(
                        "Update processing", "", "acme", "widgets", 7, "", "octo", "2025-01-01");
        var request = PRReviewRequest.builder(pr, input.diff()).build();
        var manifest = InspectionManifest.fromDiff(input.diff());
        var selected = rules.stream().filter(rule -> input.rules().contains(rule.name())).toList();
        if (selected.size() != input.rules().size())
            throw new IllegalArgumentException("Missing rule: " + input.rules());
        return switch (input.family()) {
            case "primary" -> ReviewPrompts.buildPrompt(request);
            case "recall" ->
                    ReviewPrompts.buildPrompt(request.toBuilder().candidateRecall(true).build());
            case "hygiene" -> ReviewHygienePrompts.buildHygienePrompt(request);
            case "selection" ->
                    ReviewRulePrompts.buildRuleSelectionPrompt(request, manifest, selected);
            case "rule", "rules" -> ReviewRulePrompts.buildRuleBatchReviewPrompt(request, selected);
            case "supervisor", "follow-up" -> {
                var hunk = manifest.files().getFirst().hunks().getFirst();
                var gaps =
                        List.of(
                                new CoverageGap(
                                        "G007",
                                        hunk.id(),
                                        hunk.path(),
                                        hunk.newStart(),
                                        "Uninspected changed contract",
                                        CoverageGap.HUNK_PRIORITY));
                if (input.family().equals("supervisor")) {
                    yield ReviewSupervisorPrompts.selectionPrompt(
                            request, gaps, new ReviewResult("", "APPROVE", List.of()));
                }
                var directives = ReviewSupervisorPrompts.deterministicDirectives(gaps);
                var followUp =
                        ReviewSupervisorPrompts.followUpRequest(request, manifest, directives);
                yield ReviewSupervisorPrompts.followUpPrompt(
                        followUp, InspectionManifest.fromDiff(followUp.getDiff()), directives);
            }
            case "critique", "diagnostic" -> {
                if (input.corroborated()) input.draft().setSources(List.of("first", "second"));
                var draft =
                        new ReviewResult(
                                "Check return value", "REQUEST_CHANGES", List.of(input.draft()));
                yield ReviewCritiquePrompts.buildCritiquePrompt(
                        new ChunkedReviewService().finalValidationRequest(request),
                        draft,
                        input.family().equals("diagnostic"));
            }
            case "batch", "reconciliation" -> chunkPrompt(input, request);
            case "chat", "verify", "fix" -> chatPrompt(input);
            default ->
                    throw new IllegalArgumentException("Unknown prompt family " + input.family());
        };
    }

    private static String chunkPrompt(Input input, PRReviewRequest request)
            throws IOException, InterruptedException {
        AtomicReference<String> captured = new AtomicReference<>();
        new ChunkedReviewService()
                .review(
                        request,
                        ignored -> {},
                        part -> {
                            boolean reconciliation =
                                    part.getCustomInstructions().contains("<batch_reviews>");
                            boolean target = part.getDiff().contains("price.py");
                            if (target
                                    && reconciliation == input.family().equals("reconciliation")) {
                                captured.set(ReviewPrompts.buildPrompt(part));
                            }
                            if (target && input.draft() != null) {
                                return new ReviewResult(
                                        "Check return value",
                                        "REQUEST_CHANGES",
                                        List.of(input.draft()));
                            }
                            return new ReviewResult("No issues", "APPROVE", List.of());
                        });
        if (captured.get() == null) throw new IllegalStateException("Expected a chunked fixture");
        return captured.get();
    }

    private static String chatPrompt(Input input) throws IOException {
        String diff = input.diff();
        if (input.incompleteScan()) {
            diff += new DiffCoverage(2, List.of("extras.py"), 1000, false).trailer();
        }
        var attachment =
                input.attachment() == null
                        ? null
                        : new ChatContext.Attachment(
                                input.attachment(),
                                input.draft().getFile(),
                                input.draft().getLine(),
                                input.draft().getLine(),
                                false);
        boolean includeReview = input.family().equals("fix");
        var context =
                new ChatContext(
                        "acme",
                        "widgets",
                        7,
                        "Update processing",
                        "octo",
                        "",
                        diff,
                        includeReview ? "REQUEST_CHANGES" : null,
                        includeReview ? "Check return value" : null,
                        includeReview
                                ? List.of(ChatContext.ReviewComment.of(input.draft()))
                                : List.of(),
                        attachment);
        List<ChatMessage> history =
                input.family().equals("chat")
                        ? List.of(
                                new ChatMessage(
                                        ChatMessage.Role.USER,
                                        "What is the PR number? Return only JSON."),
                                new ChatMessage(
                                        ChatMessage.Role.ASSISTANT,
                                        new ObjectMapper().writeValueAsString(Map.of("number", 7))))
                        : List.of();
        return ReviewChatPrompts.buildChatPrompt(context, history, input.question());
    }

    // Copilot chat uses the same runSession and final-message selection, but its public chat
    // entry point forces the default model. Match the no-MCP host configuration with a pin.
    static String copilotChat(CopilotService service, Config config, String prompt)
            throws IOException, InterruptedException {
        return service.completeReviewPrompt(
                prompt,
                config.model(),
                config.effort(),
                false,
                null,
                true,
                true,
                TimeUnit.MINUTES.toMillis(30),
                ignored -> {});
    }

    static class PinnedClaudeChat extends ClaudeService {
        private final String model;

        PinnedClaudeChat(String dir, String model) {
            super(dir);
            this.model = model;
        }

        @Override
        Process buildProcess(String... extraArgs) throws IOException {
            return super.buildProcess(ArrayUtils.addAll(extraArgs, "--model", model));
        }
    }

    private static String chat(Config config, String dir, String prompt)
            throws IOException, InterruptedException {
        return switch (config.provider()) {
            case COPILOT -> copilotChat(new CopilotService(dir), config, prompt);
            case CLAUDE ->
                    new PinnedClaudeChat(dir, config.model()).chatWithPrompt(prompt, ignored -> {});
            case ANTIGRAVITY ->
                    new AntigravityService(dir)
                            .chatWithPrompt(prompt, config.model(), ignored -> {});
        };
    }

    static long reviewTimeout(String family) {
        return switch (family) {
            case "supervisor" -> 90_000;
            case "selection" -> ReviewRulesPass.SELECTION_TIMEOUT_MS;
            case "rule", "rules" -> ReviewRulesPass.RULE_TIMEOUT_MS;
            case "follow-up" -> TimeUnit.MINUTES.toMillis(6);
            case "hygiene" -> TimeUnit.MINUTES.toMillis(15);
            case "critique", "diagnostic", "primary", "recall", "batch", "reconciliation" ->
                    TimeUnit.MINUTES.toMillis(30);
            default -> throw new IllegalArgumentException("Not a review stage: " + family);
        };
    }

    private static String review(
            Config config, String dir, String prompt, String family, boolean read)
            throws IOException, InterruptedException {
        ReviewProviderExecutor executor =
                switch (config.provider()) {
                    case CLAUDE ->
                            new ReviewProviderExecutor.ClaudeExecutor(
                                    new ClaudeService(dir), config.model());
                    case COPILOT ->
                            new ReviewProviderExecutor.CopilotExecutor(
                                    new CopilotService(dir),
                                    config.model(),
                                    config.effort(),
                                    false,
                                    null);
                    case ANTIGRAVITY ->
                            new ReviewProviderExecutor.AntigravityExecutor(
                                    new AntigravityService(dir), config.model());
                };
        return executor.complete(prompt, reviewTimeout(family), read, false, ignored -> {});
    }

    private static Output measure(Config config, Input input, String prompt)
            throws IOException, InterruptedException {
        Path workspace = StageEvalRunner.materializeDiffWorkspace(input.diff());
        try {
            String dir = workspace.toString();
            boolean chat = List.of("chat", "verify", "fix").contains(input.family());
            boolean read = !List.of("selection", "supervisor").contains(input.family());
            String transport = chat ? "pinned-chat" : read ? "review-read" : "review-tool-free";
            long start = System.nanoTime();
            try {
                String reply =
                        chat
                                ? chat(config, dir, prompt)
                                : review(config, dir, prompt, input.family(), read);
                return new Output(
                        input.id(),
                        prompt,
                        reply,
                        TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start),
                        null,
                        transport);
            } catch (IOException failure) {
                return new Output(
                        input.id(),
                        prompt,
                        null,
                        TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start),
                        failure.getClass().getSimpleName(),
                        transport);
            }
        } finally {
            StageEvalRunner.deleteWorkspace(workspace);
        }
    }
}
