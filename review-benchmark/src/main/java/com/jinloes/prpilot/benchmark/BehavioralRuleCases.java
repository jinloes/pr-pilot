package com.jinloes.prpilot.benchmark;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.jinloes.prpilot.benchmark.StageEvalRunner.EvalCase;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Matched changes with a blank primary: positive findings must come from a rule. */
final class BehavioralRuleCases {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String ANCHOR = "operation.js:2";

    private BehavioralRuleCases() {}

    static List<EvalCase> cases() {
        List<EvalCase> cases = new ArrayList<>();
        add(
                cases,
                "stale-async-completion",
                "Only the most recent selection may update the shared preview. Loads may overlap.",
                "async function select(id) { const n = ++generation; const data = await load(id); if (n === generation) preview = data; }",
                "async function select(id) { preview = await load(id); }",
                "async function select(id) { const n = ++generation; const data = await load(id); if (generation !== n) return; preview = data; }",
                "async function select(id) { const ticket = ++generation; const value = await load(id); if (ticket === generation) preview = value; }",
                "The preview displays each completed load in completion order, regardless of selection.",
                "async function select(id) { return deliver(await load(id)); }",
                "function switchTabs(a, b) { select(a); select(b); }",
                "When B finishes before A, A overwrites the latest preview. Check generation before assignment.");
        add(
                cases,
                "partial-batch-success",
                "saveAll returns one boolean per item; sync returns true only if every item was saved.",
                "async function sync(rows) { return (await saveAll(rows)).every(Boolean); }",
                "async function sync(rows) { await saveAll(rows); return true; }",
                "async function sync(rows) { return !(await saveAll(rows)).includes(false); }",
                "async function sync(rows) { const saved = await saveAll(rows); if (saved.some(ok => !ok)) return false; return true; }",
                "sync reports only whether saveAll returned normally. Failed items are retried independently.",
                "async function sync(rows) { await dispatch(rows); return true; }",
                "async function drain(rows) { return await sync(rows); }",
                "For [true,false] the rejected item is reported saved. Check every item before returning true.");
        add(
                cases,
                "absent-vs-explicit-value",
                "Patch accepts optional boolean enabled. Omission preserves the previous value.",
                "function patch(p) { if ('enabled' in p) settings.enabled = p.enabled; }",
                "function patch(p) { settings.enabled = p.enabled ?? false; }",
                "function patch(p) { settings.enabled = p.enabled ?? settings.enabled; }",
                "function patch(p) { Object.assign(settings, p); }",
                "Full replacement: an omitted enabled flag resets to false.",
                "function patch(p) { settings.enabled = decode(p); }",
                "function rename(name) { patch({name}); }",
                "With enabled true, a patch without enabled clears it. Preserve the old value on omission.");
        add(
                cases,
                "cancellation-without-propagation",
                "An aborted upload must never publish. send resolves normally after abort.",
                "async function upload(signal) { await send(); if (!signal.aborted) publish(); }",
                "async function upload(signal) { await send(); publish(); }",
                "async function upload(signal) { await send(); if (signal.aborted) return; publish(); }",
                "async function upload(signal) { await send(); if (signal.aborted === false) publish(); }",
                "Abort detaches the progress view only. Every successful send must publish.",
                "async function upload(signal) { await transmitAndPublish(signal); }",
                "function start(controller) { upload(controller.signal); return () => controller.abort(); }",
                "Abort during send still publishes on completion. Recheck the signal before publishing.");
        add(
                cases,
                "changed-contract-unchanged-consumer",
                "Rows are objects. A missing row must render the empty panel.",
                "function find(rows, id) { return rows.find(r => r.id === id) ?? null; }",
                "function find(rows, id) { return rows.find(r => r.id === id); }",
                "function find(rows, id) { return rows.find(r => r.id === id) || null; }",
                "function find(rows, id) { return rows.filter(r => r.id === id)[0] ?? null; }",
                "Only existing IDs from this immutable snapshot can be passed to render; missing IDs are not supported.",
                "function find(rows, id) { return lookup(rows, id); }",
                "function render(rows, id) { const row = find(rows, id); return row === null ? emptyPanel() : row.title; }",
                "A miss now returns undefined; render checks only null and reads undefined.title. Restore the null sentinel.");
        add(
                cases,
                "deadline-origin",
                "Expire 60s after commit. activate returns the original commit time in ms even on retry.",
                "async function start() { scheduleAt((await activate()) + 60000); }",
                "async function start() { await activate(); scheduleAt(nowMs() + 60000); }",
                "async function start() { const committed = await activate(); scheduleAt(committed + 60000); }",
                "async function start() { const end = (await activate()) + 60000; scheduleAt(end); }",
                "Expire 60s after the caller observes successful completion, not after commit.",
                "async function start() { scheduleAt(await expiryMs()); }",
                "function activate() { return store.commit().then(ms => delay(30000).then(() => ms)); }",
                "A 30s acknowledgement delay moves expiry from 60s to 90s. Use the original commit time.");
        return cases;
    }

    private static void add(
            List<EvalCase> cases,
            String rule,
            String contract,
            String before,
            String defect,
            String fixed,
            String safe,
            String intentional,
            String unknown,
            String caller,
            String finding) {
        cases.add(example(rule, "defect", contract, before, defect, caller, finding, false));
        cases.add(example(rule, "fixed", contract, defect, fixed, caller, null, false));
        cases.add(example(rule, "safe", contract, before, safe, caller, null, false));
        cases.add(example(rule, "intentional", intentional, before, defect, caller, null, false));
        cases.add(example(rule, "insufficient", contract, before, unknown, caller, null, false));
        cases.add(example(rule, "cross-file", contract, before, defect, caller, finding, true));
    }

    private static EvalCase example(
            String rule,
            String variant,
            String contract,
            String before,
            String after,
            String caller,
            String finding,
            boolean crossFile) {
        String diff =
                """
                diff --git a/operation.js b/operation.js
                --- a/operation.js
                +++ b/operation.js
                @@ -1,%d +1,%d @@
                 // %s
                -%s
                +%s
                """
                                .formatted(
                                        crossFile ? 2 : 3,
                                        crossFile ? 2 : 3,
                                        contract,
                                        before,
                                        after)
                        + (crossFile
                                ? """
                diff --git a/view.js b/view.js
                --- a/view.js
                +++ b/view.js
                @@ -1,2 +1,2 @@
                -// UI
                +// UI entry point
                 %s
                """
                                        .formatted(caller)
                                : " " + caller + "\n");
        JsonNode empty =
                JSON.valueToTree(
                        Map.of("summary", "", "verdict", "APPROVE", "lineComments", List.of()));
        boolean positive = finding != null;
        JsonNode response =
                positive
                        ? JSON.valueToTree(
                                Map.of(
                                        "summary",
                                        "",
                                        "verdict",
                                        "COMMENT",
                                        "lineComments",
                                        List.of(
                                                Map.of(
                                                        "file",
                                                        "operation.js",
                                                        "line",
                                                        2,
                                                        "type",
                                                        "issue",
                                                        "category",
                                                        "correctness",
                                                        "severity",
                                                        "major",
                                                        "confidence",
                                                        "high",
                                                        "body",
                                                        finding,
                                                        "rationale",
                                                        contract))))
                        : empty;
        return new EvalCase(
                rule + "-" + variant,
                "Update operation",
                "The scripts share a global scope.",
                diff,
                true,
                false,
                true,
                List.of(),
                empty,
                empty,
                empty,
                JSON.valueToTree(Map.of("triggered", List.of(rule))),
                Map.of(rule, response),
                null,
                positive ? List.of(ANCHOR) : List.of(),
                positive ? List.of() : List.of(ANCHOR),
                positive ? List.of("rule: " + rule) : List.of(),
                null,
                true);
    }
}
