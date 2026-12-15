package com.jinloes.prpilot.benchmark;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.jinloes.prpilot.benchmark.StageEvalRunner.EvalCase;
import com.jinloes.prpilot.model.LineComment;
import com.jinloes.prpilot.model.ReviewProvider;
import com.jinloes.prpilot.model.ReviewResult;
import com.jinloes.prpilot.review.PromptCompleter;
import com.jinloes.prpilot.review.ReviewPrompts;
import com.jinloes.prpilot.review.ReviewStageReplay;
import com.jinloes.prpilot.review.ReviewStageReplay.StageCall;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;
import org.apache.commons.lang3.StringUtils;

/** One isolated resource snapshot. Reference comments are only passed to the judge after review. */
public final class PromptTrial {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Pattern RULE_RESULT =
            Pattern.compile("^Rule (.+) found (\\d+) findings?$");

    private PromptTrial() {}

    record Config(
            boolean live,
            ReviewProvider provider,
            String model,
            String effort,
            String judgeModel,
            String rules,
            List<String> ruleNames,
            List<EvalCase> cases) {}

    record Measurement(
            String id,
            int expected,
            int returned,
            int matches,
            int duplicates,
            long preparationMs,
            long wallMs,
            List<StageCall> stages,
            int judgeCalls,
            List<String> validationLosses,
            List<String> failures,
            boolean incomplete,
            Map<String, Integer> ruleFindings,
            List<String> retainedRules,
            List<String> matchedAnchors) {}

    public static void main(String[] args) throws Exception {
        if (args.length == 1 && args[0].equals("fixtures")) {
            System.out.println(JSON.writeValueAsString(BehavioralRuleCases.cases()));
            return;
        }
        if (args.length != 1) throw new IllegalArgumentException("Expected a trial configuration");
        var config = JSON.readValue(Path.of(args[0]).toFile(), Config.class);
        if (!ReviewStageReplay.snapshotRuleNames(config.rules()).equals(config.ruleNames())) {
            throw new IllegalArgumentException("Loaded rules do not match snapshot order");
        }
        if (config.live()
                && (config.provider() == null
                        || StringUtils.isAnyBlank(config.model(), config.judgeModel()))) {
            throw new IllegalArgumentException("Pin the live provider, model and judge");
        }
        List<Measurement> rows = new ArrayList<>();
        int number = 0;
        for (var example : config.cases()) rows.add(run(config, example, ++number));
        System.out.println(
                JSON.writeValueAsString(
                        Map.of("promptVersion", ReviewPrompts.PROMPT_VERSION, "cases", rows)));
    }

    static Measurement run(Config config, EvalCase example, int number) throws Exception {
        List<StageCall> stages = Collections.synchronizedList(new ArrayList<>());
        List<String> statuses = Collections.synchronizedList(new ArrayList<>());
        AtomicInteger judges = new AtomicInteger();
        List<Finding> expected = references(example);
        long start = System.nanoTime();
        Path workspace = StageEvalRunner.materializeDiffWorkspace(example.diff());
        try {
            var request =
                    StageEvalRunner.requestFor(number, example).toBuilder()
                            .builtInRules(false)
                            .rulesDirectory(example.builtInRules() ? config.rules() : null)
                            .build();
            var recorded = config.live() ? null : StageEvalRunner.toRecordedStages(example);
            long ready = System.nanoTime();
            long preparation = TimeUnit.NANOSECONDS.toMillis(ready - start);
            ReviewResult result;
            try {
                result =
                        ReviewStageReplay.measureReview(
                                request,
                                recorded,
                                config.provider(),
                                config.model(),
                                config.effort(),
                                workspace.toFile(),
                                example.selfCritique(),
                                example.supervisorEnabled(),
                                statuses::add,
                                stages::add);
            } catch (IOException failure) {
                if (!config.live()) throw failure;
                return new Measurement(
                        example.id(),
                        expected.size(),
                        0,
                        0,
                        0,
                        preparation,
                        TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - ready),
                        stages,
                        0,
                        List.of(),
                        List.of("Review failed: " + failure.getClass().getSimpleName()),
                        true,
                        Map.of(),
                        List.of(),
                        List.of());
            }
            long wall = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - ready);
            var score = StageEvalRunner.score(example, result, statuses, ready);
            List<Finding> actual = new ArrayList<>();
            for (LineComment c : result.getLineComments()) {
                actual.add(new Finding("A" + actual.size(), c.getFile(), c.getLine(), c.getBody()));
            }
            List<String> failures = new ArrayList<>();
            Map<String, Integer> ruleFindings = new LinkedHashMap<>();
            for (String status : statuses) {
                var match = RULE_RESULT.matcher(status);
                if (match.matches())
                    ruleFindings.put(match.group(1), Integer.parseInt(match.group(2)));
            }
            var retained =
                    ruleFindings.keySet().stream()
                            .filter(
                                    rule ->
                                            result.getLineComments().stream()
                                                    .anyMatch(
                                                            c ->
                                                                    StringUtils.defaultString(
                                                                                            c
                                                                                                    .getRationale())
                                                                                    .endsWith(
                                                                                            "(rule: "
                                                                                                    + rule
                                                                                                    + ")")
                                                                            || ("rule: " + rule)
                                                                                    .equals(
                                                                                            c
                                                                                                    .getRationale())))
                            .toList();
            boolean incomplete =
                    score.incomplete()
                            || stages.stream().anyMatch(s -> !s.succeeded())
                            || statuses.stream()
                                    .anyMatch(
                                            s ->
                                                    s.startsWith("Skipped ")
                                                            || s.endsWith(" calls failed)")
                                                            || s.endsWith(" call failed)"));
            if (incomplete) failures.add("Incomplete review");
            int hits = 0;
            List<String> matchedAnchors = new ArrayList<>();
            try {
                FindingMatcher.Judge judge = null;
                if (config.live()) {
                    var completer =
                            PromptCompleter.forProvider(
                                    config.provider().getId(),
                                    workspace.toString(),
                                    config.judgeModel(),
                                    config.effort(),
                                    null);
                    judge =
                            new LlmJudge(
                                    prompt -> {
                                        judges.incrementAndGet();
                                        return completer.complete(prompt, LlmJudge.TIMEOUT_MILLIS);
                                    },
                                    JSON);
                }
                var matched = matchExact(expected, actual, judge);
                hits = matched.matches().size();
                for (var pair : matched.matches())
                    matchedAnchors.add(pair.expected().path() + ":" + pair.expected().line());
                for (var miss : matched.misses())
                    failures.add(miss.expected().id() + ": " + miss.reason());
                for (var extra : matched.extras())
                    failures.add("Unexpected " + extra.path() + ":" + extra.line());
            } catch (IOException invalidJudge) {
                incomplete = true;
                failures.add("Judge failed: " + invalidJudge.getClass().getSimpleName());
            }
            return new Measurement(
                    example.id(),
                    expected.size(),
                    actual.size(),
                    hits,
                    score.repeatedAnchors(),
                    preparation,
                    wall,
                    stages,
                    judges.get(),
                    score.expectedAnchorsDroppedByValidation(),
                    failures,
                    incomplete,
                    ruleFindings,
                    retained,
                    matchedAnchors);
        } finally {
            StageEvalRunner.deleteWorkspace(workspace);
        }
    }

    static FindingMatcher.Outcome matchExact(
            List<Finding> expected, List<Finding> actual, FindingMatcher.Judge judge)
            throws IOException, InterruptedException {
        return FindingMatcher.match(
                expected,
                actual,
                0,
                pairs -> {
                    var exact =
                            pairs.stream()
                                    .filter(p -> p.expected().line() == p.actual().line())
                                    .toList();
                    if (exact.isEmpty()) return List.of();
                    if (judge != null) return judge.sameIssue(exact);
                    return exact.stream()
                            .filter(p -> p.expected().body().equals(p.actual().body()))
                            .toList();
                });
    }

    static List<Finding> references(EvalCase example) throws IOException {
        if (!example.exactAnchors() || example.expectedKeptAnchors() == null) {
            throw new IllegalArgumentException(
                    "Comparison requires explicit exact anchors: " + example.id());
        }
        List<Finding> findings = new ArrayList<>();
        for (String anchor : example.expectedKeptAnchors()) {
            var sources = new ArrayList<JsonNode>();
            if (example.ruleAgentResponses() != null)
                sources.addAll(example.ruleAgentResponses().values());
            sources.add(example.primaryResponse());
            Finding reference = null;
            for (var source : sources) {
                if (source == null) continue;
                for (var node : source.path("lineComments")) {
                    var c = JSON.treeToValue(node, LineComment.class);
                    if (anchor.equals(c.getFile() + ":" + c.getLine())
                            && StringUtils.isNotBlank(c.getBody())) {
                        if (reference != null && !reference.body().equals(c.getBody())) {
                            throw new IllegalArgumentException(
                                    "Conflicting references at " + anchor);
                        }
                        reference =
                                new Finding(
                                        "E" + findings.size(),
                                        c.getFile(),
                                        c.getLine(),
                                        c.getBody());
                    }
                }
            }
            if (reference == null)
                throw new IllegalArgumentException("Missing reference at " + anchor);
            findings.add(reference);
        }
        return findings;
    }
}
