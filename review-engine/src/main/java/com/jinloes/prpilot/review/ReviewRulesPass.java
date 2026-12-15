package com.jinloes.prpilot.review;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.jinloes.prpilot.model.LineComment;
import com.jinloes.prpilot.model.PRReviewRequest;
import com.jinloes.prpilot.model.ReviewResult;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.commons.lang3.StringUtils;
import org.apache.commons.lang3.Strings;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Applies the reviewer's local review rules. One tool-free call selects the structured rules whose
 * trigger matches the PR (failing open to every rule); unstructured rules always run. Consecutive
 * structured rules are grouped into small read-only agent batches ({@link
 * #MAX_STRUCTURED_RULES_PER_BATCH}) while unstructured rules run one per agent, under one overall
 * deadline. Status is reported only from the calling thread because host status sinks are not
 * thread-safe.
 */
final class ReviewRulesPass {
    private static final Logger log = LoggerFactory.getLogger(ReviewRulesPass.class);
    static final int MAX_RULES_PER_REVIEW = 25;
    static final int MAX_STRUCTURED_RULES_PER_BATCH = 3;
    static final int RULE_CONCURRENCY = 3;
    static final long RULE_PHASE_DEADLINE_MS = 12L * 60L * 1000L;
    static final long SELECTION_TIMEOUT_MS = 90_000;
    static final long RULE_TIMEOUT_MS = 10L * 60L * 1000L;
    static final int MAX_RATIONALE_CHARS = 200;
    private static final long POLL_MS = 250;
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Consumer<String> NO_STATUS = ignored -> {};
    private static final Pattern TRAILING_RULE_TAG =
            Pattern.compile("(?i)\\s*\\(\\s*rule:\\s*([^)]+?)\\s*\\)\\s*$");
    private static final Pattern STANDALONE_RULE_TAG =
            Pattern.compile("(?i)^\\s*rule:\\s*(\\S+?)\\s*$");
    private static final Pattern IDENTIFIER_TOKEN = Pattern.compile("[a-z0-9]{3,}");
    private static final Set<String> STOP_TOKENS =
            Set.of(
                    "and", "are", "but", "can", "for", "from", "has", "have", "into", "its", "may",
                    "not", "one", "only", "out", "per", "rule", "same", "that", "the", "their",
                    "them", "then", "there", "these", "this", "use", "uses", "using", "when",
                    "where", "which", "with", "without");

    record RuleBatch(int startIndex, List<LocalReviewRules.Rule> rules) {}

    /** The pipeline's per-call authority check: cancellation plus, in deep review, pinned state. */
    interface AuthorityCheck {
        void check() throws IOException, InterruptedException;
    }

    private final ReviewProviderExecutor provider;
    private final AuthorityCheck authority;
    private final long deadlineMillis;
    private final long pollMillis;

    ReviewRulesPass(ReviewProviderExecutor provider, AuthorityCheck authority) {
        this(provider, authority, RULE_PHASE_DEADLINE_MS, POLL_MS);
    }

    ReviewRulesPass(
            ReviewProviderExecutor provider,
            AuthorityCheck authority,
            long deadlineMillis,
            long pollMillis) {
        this.provider = provider;
        this.authority = authority;
        this.deadlineMillis = deadlineMillis;
        this.pollMillis = pollMillis;
    }

    /**
     * Selects and applies {@code rules}, returning their anchored findings in rule load order.
     *
     * @param request the full review request, used for selection
     * @param ruleRequest the request rule agents review; a chunked review passes the condensed
     *     index
     */
    ReviewResult run(
            List<LocalReviewRules.Rule> rules,
            PRReviewRequest request,
            PRReviewRequest ruleRequest,
            InspectionManifest manifest,
            Consumer<String> onStatus)
            throws IOException, InterruptedException {
        if (rules.isEmpty()) return empty();
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(deadlineMillis);
        ExecutorService executor =
                Executors.newFixedThreadPool(
                        RULE_CONCURRENCY,
                        runnable -> {
                            Thread thread = new Thread(runnable, "pr-pilot-review-rule");
                            thread.setDaemon(true);
                            return thread;
                        });
        try {
            Set<String> triggered = select(rules, request, manifest, executor, deadline, onStatus);
            if (triggered == null) return empty();
            List<LocalReviewRules.Rule> selected =
                    rules.stream()
                            .filter(rule -> !rule.structured() || triggered.contains(rule.name()))
                            .toList();
            List<LocalReviewRules.Rule> applied =
                    selected.subList(0, Math.min(selected.size(), MAX_RULES_PER_REVIEW));
            onStatus.accept(
                    "Rules: "
                            + rules.size()
                            + " loaded, "
                            + applied.size()
                            + " selected"
                            + (applied.isEmpty() ? "" : " (" + names(applied) + ")"));
            if (selected.size() > applied.size()) {
                List<LocalReviewRules.Rule> skipped =
                        selected.subList(applied.size(), selected.size());
                onStatus.accept(
                        "Skipped "
                                + skipped.size()
                                + " rules over the "
                                + MAX_RULES_PER_REVIEW
                                + "-rule limit: "
                                + names(skipped));
            }
            return apply(applied, ruleRequest, manifest, executor, deadline, onStatus);
        } finally {
            executor.shutdownNow();
        }
    }

    /**
     * Returns the triggered structured rule names, every structured name when selection fails, or
     * null when the phase deadline expired during selection.
     */
    private Set<String> select(
            List<LocalReviewRules.Rule> rules,
            PRReviewRequest request,
            InspectionManifest manifest,
            ExecutorService executor,
            long deadline,
            Consumer<String> onStatus)
            throws IOException, InterruptedException {
        List<LocalReviewRules.Rule> structured =
                rules.stream().filter(LocalReviewRules.Rule::structured).toList();
        if (structured.isEmpty()) return Set.of();
        Set<String> all = new LinkedHashSet<>();
        structured.forEach(rule -> all.add(rule.name()));
        authority.check();
        String prompt = ReviewRulePrompts.buildRuleSelectionPrompt(request, manifest, structured);
        Future<String> future =
                executor.submit(
                        () ->
                                provider.complete(
                                        prompt, SELECTION_TIMEOUT_MS, false, false, NO_STATUS));
        Set<String> triggered = null;
        try {
            while (!future.isDone()) {
                provider.checkCancelled();
                if (expired(deadline)) {
                    future.cancel(true);
                    onStatus.accept(deadlineStatus(names(rules)));
                    return null;
                }
                try {
                    future.get(waitMillis(deadline), TimeUnit.MILLISECONDS);
                } catch (TimeoutException pending) {
                    // Recheck cancellation and the overall deadline between bounded waits.
                }
            }
            triggered = parseSelection(future.get());
        } catch (ExecutionException failed) {
            rethrowInterruption(failed);
            log.warn("Rule selection failed; applying every rule", failed.getCause());
        } finally {
            future.cancel(true);
        }
        if (triggered == null) {
            onStatus.accept("Rule selection failed; applying all " + all.size() + " rules");
            return all;
        }
        triggered.retainAll(all);
        return triggered;
    }

    private ReviewResult apply(
            List<LocalReviewRules.Rule> rules,
            PRReviewRequest ruleRequest,
            InspectionManifest manifest,
            ExecutorService executor,
            long deadline,
            Consumer<String> onStatus)
            throws IOException, InterruptedException {
        List<RuleBatch> batches = partitionBatches(rules);
        @SuppressWarnings("unchecked")
        List<LineComment>[] results = new List[rules.size()];
        Map<Future<Map<String, List<LineComment>>>, Integer> running = new LinkedHashMap<>();
        var completed = new ExecutorCompletionService<Map<String, List<LineComment>>>(executor);
        int next = 0;
        try {
            while (next < batches.size() || !running.isEmpty()) {
                while (next < batches.size()
                        && running.size() < RULE_CONCURRENCY
                        && !expired(deadline)) {
                    authority.check();
                    RuleBatch batch = batches.get(next);
                    running.put(
                            completed.submit(
                                    () -> applyBatch(batch.rules(), ruleRequest, manifest)),
                            next);
                    next++;
                }
                provider.checkCancelled();
                if (expired(deadline)) {
                    List<LocalReviewRules.Rule> skipped = new ArrayList<>();
                    running.forEach(
                            (future, batchIndex) -> {
                                future.cancel(true);
                                skipped.addAll(batches.get(batchIndex).rules());
                            });
                    running.clear();
                    for (int idx = next; idx < batches.size(); idx++) {
                        skipped.addAll(batches.get(idx).rules());
                    }
                    onStatus.accept(deadlineStatus(names(skipped)));
                    break;
                }
                if (!collectFinished(batches, running, results, onStatus)) {
                    completed.poll(waitMillis(deadline), TimeUnit.MILLISECONDS);
                }
            }
        } finally {
            running.keySet().forEach(future -> future.cancel(true));
        }
        List<LineComment> comments = new ArrayList<>();
        for (List<LineComment> result : results) {
            if (result != null) comments.addAll(result);
        }
        return new ReviewResult("", "COMMENT", comments);
    }

    static List<RuleBatch> partitionBatches(List<LocalReviewRules.Rule> rules) {
        List<RuleBatch> batches = new ArrayList<>();
        List<LocalReviewRules.Rule> currentStructured = new ArrayList<>();
        int currentStart = 0;
        for (int index = 0; index < rules.size(); index++) {
            LocalReviewRules.Rule rule = rules.get(index);
            if (rule.structured()) {
                if (currentStructured.isEmpty()) {
                    currentStart = index;
                }
                currentStructured.add(rule);
                if (currentStructured.size() == MAX_STRUCTURED_RULES_PER_BATCH) {
                    batches.add(new RuleBatch(currentStart, List.copyOf(currentStructured)));
                    currentStructured.clear();
                }
            } else {
                if (!currentStructured.isEmpty()) {
                    batches.add(new RuleBatch(currentStart, List.copyOf(currentStructured)));
                    currentStructured.clear();
                }
                batches.add(new RuleBatch(index, List.of(rule)));
            }
        }
        if (!currentStructured.isEmpty()) {
            batches.add(new RuleBatch(currentStart, List.copyOf(currentStructured)));
        }
        return List.copyOf(batches);
    }

    private boolean collectFinished(
            List<RuleBatch> batches,
            Map<Future<Map<String, List<LineComment>>>, Integer> running,
            List<LineComment>[] results,
            Consumer<String> onStatus)
            throws InterruptedException {
        boolean any = false;
        Iterator<Map.Entry<Future<Map<String, List<LineComment>>>, Integer>> entries =
                running.entrySet().iterator();
        while (entries.hasNext()) {
            Map.Entry<Future<Map<String, List<LineComment>>>, Integer> entry = entries.next();
            if (!entry.getKey().isDone()) continue;
            entries.remove();
            any = true;
            RuleBatch batch = batches.get(entry.getValue());
            try {
                Map<String, List<LineComment>> byRule = entry.getKey().get();
                for (int offset = 0; offset < batch.rules().size(); offset++) {
                    LocalReviewRules.Rule rule = batch.rules().get(offset);
                    List<LineComment> ruleComments = byRule.getOrDefault(rule.name(), List.of());
                    results[batch.startIndex() + offset] = ruleComments;
                    onStatus.accept(
                            "Rule " + rule.name() + " found " + findings(ruleComments.size()));
                }
            } catch (ExecutionException failed) {
                // A cancelled review interrupts its agents; that is not a rule failure.
                rethrowInterruption(failed);
                for (LocalReviewRules.Rule rule : batch.rules()) {
                    log.warn("Rule {} failed; continuing", rule.name(), failed.getCause());
                    onStatus.accept("Rule " + rule.name() + " failed; continuing");
                }
            }
        }
        return any;
    }

    /**
     * Propagates review cancellation or a provider interruption instead of treating it as failure.
     */
    private void rethrowInterruption(ExecutionException failed) throws InterruptedException {
        provider.checkCancelled();
        if (failed.getCause() instanceof InterruptedException interrupted) throw interrupted;
    }

    private Map<String, List<LineComment>> applyBatch(
            List<LocalReviewRules.Rule> batch,
            PRReviewRequest ruleRequest,
            InspectionManifest manifest)
            throws IOException, InterruptedException {
        String prompt = ReviewRulePrompts.buildRuleBatchReviewPrompt(ruleRequest, batch);
        String raw = provider.complete(prompt, RULE_TIMEOUT_MS, true, false, NO_STATUS);
        ReviewResult parsed =
                ReviewResultParser.parseReview(raw, ReviewResultParser.RECALL_MAX_LINE_COMMENTS);
        // Rule findings bypass the first-pass validation, so an unanchored one must never survive.
        ReviewResult anchored = ReviewAnchorValidator.validate(parsed, manifest);
        Map<String, List<LineComment>> byRule = new LinkedHashMap<>();
        for (LocalReviewRules.Rule rule : batch) {
            byRule.put(rule.name(), new ArrayList<>());
        }
        if (batch.size() == 1) {
            String ruleName = batch.get(0).name();
            for (LineComment comment : anchored.getLineComments()) {
                comment.setRationale(withRuleSuffix(comment.getRationale(), ruleName));
                byRule.get(ruleName).add(comment);
            }
            return byRule;
        }
        for (LineComment comment : anchored.getLineComments()) {
            String matchedName =
                    resolveBatchRuleName(comment.getRationale(), comment.getBody(), batch);
            String baseRationale = stripTrailingRuleTag(comment.getRationale());
            comment.setRationale(withRuleSuffix(baseRationale, matchedName));
            byRule.get(matchedName).add(comment);
        }
        return byRule;
    }

    static String resolveBatchRuleName(String rationale, List<LocalReviewRules.Rule> batch) {
        return resolveBatchRuleName(rationale, "", batch);
    }

    static String resolveBatchRuleName(
            String rationale, String body, List<LocalReviewRules.Rule> batch) {
        String text = StringUtils.stripToEmpty(rationale);
        String combined = (text + " " + StringUtils.stripToEmpty(body)).trim();
        Matcher trailing = TRAILING_RULE_TAG.matcher(text);
        if (trailing.find()) {
            String candidate = StringUtils.strip(trailing.group(1));
            for (LocalReviewRules.Rule rule : batch) {
                if (rule.name().equalsIgnoreCase(candidate)) {
                    return rule.name();
                }
            }
        }
        Matcher standalone = STANDALONE_RULE_TAG.matcher(text);
        if (standalone.matches()) {
            String candidate = StringUtils.strip(standalone.group(1));
            for (LocalReviewRules.Rule rule : batch) {
                if (rule.name().equalsIgnoreCase(candidate)) {
                    return rule.name();
                }
            }
        }
        List<LocalReviewRules.Rule> longestFirst =
                batch.stream()
                        .sorted(
                                Comparator.comparingInt(
                                                (LocalReviewRules.Rule rule) ->
                                                        rule.name().length())
                                        .reversed())
                        .toList();
        for (LocalReviewRules.Rule rule : longestFirst) {
            if (Strings.CI.contains(combined, rule.name())) {
                return rule.name();
            }
        }
        Set<String> commentTokens = contentTokens(combined);
        if (!commentTokens.isEmpty()) {
            LocalReviewRules.Rule bestRule = null;
            int bestScore = 0;
            for (LocalReviewRules.Rule rule : batch) {
                int score =
                        3 * overlapCount(commentTokens, contentTokens(rule.name()))
                                + 2 * overlapCount(commentTokens, contentTokens(rule.description()))
                                + overlapCount(commentTokens, contentTokens(rule.prompt()));
                if (score > bestScore) {
                    bestScore = score;
                    bestRule = rule;
                }
            }
            if (bestRule != null) {
                return bestRule.name();
            }
        }
        return batch.get(0).name();
    }

    private static Set<String> contentTokens(String value) {
        if (StringUtils.isBlank(value)) {
            return Set.of();
        }
        Set<String> tokens = new LinkedHashSet<>();
        Matcher matcher = IDENTIFIER_TOKEN.matcher(value.toLowerCase(Locale.ROOT));
        while (matcher.find()) {
            String token = matcher.group();
            if (!STOP_TOKENS.contains(token)) {
                tokens.add(token);
            }
        }
        return tokens;
    }

    private static int overlapCount(Set<String> left, Set<String> right) {
        int count = 0;
        for (String token : left) {
            if (right.contains(token)) {
                count++;
            }
        }
        return count;
    }

    static String stripTrailingRuleTag(String rationale) {
        String text = StringUtils.stripToEmpty(rationale);
        if (STANDALONE_RULE_TAG.matcher(text).matches()) {
            return "";
        }
        Matcher trailing = TRAILING_RULE_TAG.matcher(text);
        if (trailing.find()) {
            return StringUtils.stripEnd(text.substring(0, trailing.start()), null);
        }
        return text;
    }

    /** Ends {@code rationale} with {@code (rule: name)}, truncating it to stay within the limit. */
    static String withRuleSuffix(String rationale, String name) {
        String suffix = " (rule: " + name + ")";
        String existing = StringUtils.strip(rationale);
        if (StringUtils.isEmpty(existing)) {
            return StringUtils.left("rule: " + name, MAX_RATIONALE_CHARS);
        }
        if (existing.endsWith(suffix) && existing.length() <= MAX_RATIONALE_CHARS) return existing;
        String kept =
                StringUtils.stripEnd(
                        StringUtils.left(
                                existing, Math.max(0, MAX_RATIONALE_CHARS - suffix.length())),
                        null);
        if (kept.isEmpty()) return StringUtils.left("rule: " + name, MAX_RATIONALE_CHARS);
        return kept + suffix;
    }

    /** Parses {@code {"triggered":[...]}}, returning null when the output has another shape. */
    static Set<String> parseSelection(String raw) {
        String text = StringUtils.strip(raw);
        if (StringUtils.isEmpty(text)) return null;
        int start = text.indexOf('{');
        int end = text.lastIndexOf('}');
        if (start < 0 || end < start) return null;
        try {
            JsonNode triggered = JSON.readTree(text.substring(start, end + 1)).get("triggered");
            if (triggered == null || !triggered.isArray()) return null;
            Set<String> names = new LinkedHashSet<>();
            for (JsonNode name : triggered) {
                if (!name.isTextual()) return null;
                names.add(name.asText().strip());
            }
            return names;
        } catch (IOException malformed) {
            return null;
        }
    }

    private boolean expired(long deadline) {
        return System.nanoTime() - deadline >= 0;
    }

    private long waitMillis(long deadline) {
        long remaining = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime());
        return Math.max(1, Math.min(pollMillis, remaining));
    }

    static String deadlineStatus(String skipped) {
        return "Rule phase hit the "
                + TimeUnit.MILLISECONDS.toMinutes(RULE_PHASE_DEADLINE_MS)
                + "-minute limit; skipped: "
                + skipped;
    }

    private static String names(List<LocalReviewRules.Rule> rules) {
        return String.join(", ", rules.stream().map(LocalReviewRules.Rule::name).toList());
    }

    private static String findings(int count) {
        return count + (count == 1 ? " finding" : " findings");
    }

    private static ReviewResult empty() {
        return new ReviewResult("", "COMMENT", new ArrayList<>());
    }
}
