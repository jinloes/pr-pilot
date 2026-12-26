package com.jinloes.prpilot.ui;

import com.fasterxml.jackson.databind.JsonNode;
import java.util.Set;
import org.apache.commons.lang3.StringUtils;

final class BridgeMessageValidator {

    static final int PROTOCOL_VERSION = 1;
    private static final int MAX_TEXT = 100_000;
    // Matches the draft codec limit; a longer stored suggestion would make the draft undecodable.
    private static final int MAX_SUGGESTED_CHANGE = 1_000;
    private static final int MAX_REVIEW_DIFF = 1_100_000;
    private static final int MAX_COMMENTS = 1_000;
    private static final int MAX_OPERATION_ID_LENGTH = 128;
    private static final Set<String> TYPES =
            Set.of(
                    "refreshPRs",
                    "selectPR",
                    "generateReview",
                    "saveRepositoryInstructions",
                    "continueDeepReview",
                    "listDeepReviews",
                    "cleanupDeepReview",
                    "cancelReview",
                    "saveDraft",
                    "submitReview",
                    "deleteDraft",
                    "askClaude",
                    "clearChat",
                    "cancelChat",
                    "openUrl",
                    "openFile",
                    "openSettings",
                    "runAuthLogin",
                    "webviewLayoutChanged");

    private BridgeMessageValidator() {}

    /** Says why {@link #isValid} refused a message, without its text: it can hold a review. */
    static String describeRejected(JsonNode node) {
        if (node == null || !node.isObject()) return "not an object";
        String type = node.path("type").textValue();
        if (type == null || !TYPES.contains(type)) return "unknown type";
        return node.path("protocolVersion").asInt(-1) == PROTOCOL_VERSION
                ? "\"" + type + "\" has missing or invalid fields"
                : "\"" + type + "\" uses another protocol version";
    }

    static boolean isValid(JsonNode node) {
        if (node == null
                || !node.isObject()
                || node.path("protocolVersion").asInt(-1) != PROTOCOL_VERSION
                || !node.path("type").isTextual()) {
            return false;
        }
        String type = node.path("type").asText();
        if (!TYPES.contains(type)) {
            return false;
        }
        return switch (type) {
            case "refreshPRs" ->
                    optionalEnum(node.get("state"), Set.of("open", "closed", "all"))
                            && optionalEnum(
                                    node.get("searchScope"),
                                    Set.of(
                                            "currentRepo",
                                            "authored",
                                            "assigned",
                                            "reviewRequested"))
                            && optionalBoolean(node.get("assignedToMe"))
                            && optionalBoolean(node.get("reviewRequested"));
            case "cancelReview", "clearChat", "cancelChat" ->
                    validOperationId(node.get("operationId"));
            case "openSettings", "runAuthLogin" -> true;
            case "openUrl" -> boundedText(node.get("url"), 4_096);
            case "openFile" ->
                    hasValidPrIdentity(node)
                            && validRepoRelativeFile(node.get("file"))
                            && optionalText(node.get("reviewedFileToken"), 128)
                            && optionalPositiveLine(node.get("line"));
            case "webviewLayoutChanged" -> boundedText(node.get("reason"), 4_096);
            case "askClaude" ->
                    validOperationId(node.get("operationId"))
                            && (!node.has("independentVerification")
                                    || node.get("independentVerification").isBoolean())
                            && boundedText(node.get("question"), MAX_TEXT)
                            && optionalText(node.get("context"), MAX_TEXT)
                            && validOptionalContextLocation(node.get("contextLocation"));
            case "selectPR", "deleteDraft" -> hasValidPrIdentity(node);
            case "generateReview" ->
                    validOperationId(node.get("operationId"))
                            && hasValidPrIdentity(node)
                            && optionalText(node.get("diff"), MAX_REVIEW_DIFF)
                            && optionalBoolean(node.get("chunkedReview"))
                            && optionalBoolean(node.get("intellijAssisted"))
                            && optionalBoolean(node.get("incremental"))
                            && optionalText(node.get("focusAreas"), 10_000)
                            && optionalText(node.get("customInstructions"), 20_000);
            case "saveRepositoryInstructions" ->
                    hasValidPrIdentity(node) && boundedText(node.get("instructions"), 10_000);
            case "continueDeepReview" ->
                    hasValidPrIdentity(node)
                            && validOperationId(node.get("operationId"))
                            && validOperationId(node.get("retainedId"))
                            && boundedText(node.get("server"), 255)
                            && !node.path("server").asText().isBlank();
            case "listDeepReviews" -> validOperationId(node.get("operationId"));
            case "cleanupDeepReview" ->
                    validOperationId(node.get("operationId"))
                            && validOperationId(node.get("retainedId"))
                            && node.path("projectClosed").isBoolean()
                            && node.path("projectClosed").asBoolean();
            case "saveDraft" ->
                    hasValidPrIdentity(node)
                            && node.path("saveId").canConvertToLong()
                            && node.path("saveId").asLong() > 0
                            && (node.get("result") == null || validReview(node.get("result")))
                            && (node.get("generatedResult") == null
                                    || validReview(node.get("generatedResult")))
                            && validOptionalComments(node.get("orphans"));
            case "submitReview" ->
                    hasValidPrIdentity(node)
                            && enumText(
                                    node.get("verdict"),
                                    Set.of("APPROVE", "REQUEST_CHANGES", "COMMENT"))
                            && boundedText(node.get("comment"), MAX_TEXT);
            default -> false;
        };
    }

    private static boolean hasValidPrIdentity(JsonNode node) {
        return node.path("number").canConvertToInt()
                && node.path("number").asInt() > 0
                && boundedText(node.get("owner"), 256)
                && StringUtils.isNotBlank(node.path("owner").asText())
                && boundedText(node.get("repo"), 256)
                && StringUtils.isNotBlank(node.path("repo").asText());
    }

    private static boolean validOperationId(JsonNode node) {
        return boundedText(node, MAX_OPERATION_ID_LENGTH)
                && StringUtils.isNotBlank(node.asText())
                && node.asText().chars().noneMatch(Character::isISOControl);
    }

    private static boolean validReview(JsonNode node) {
        if (node == null || !node.isObject()) {
            return false;
        }
        JsonNode comments = node.get("lineComments");
        return boundedText(node.get("summary"), MAX_TEXT)
                && enumText(node.get("verdict"), Set.of("APPROVE", "REQUEST_CHANGES", "COMMENT"))
                && comments != null
                && comments.isArray()
                && comments.size() <= MAX_COMMENTS
                && allCommentsValid(comments);
    }

    private static boolean validOptionalComments(JsonNode comments) {
        return comments == null
                || (comments.isArray()
                        && comments.size() <= MAX_COMMENTS
                        && allCommentsValid(comments));
    }

    private static boolean allCommentsValid(JsonNode comments) {
        for (JsonNode comment : comments) {
            if (!validComment(comment)) {
                return false;
            }
        }
        return true;
    }

    private static boolean validComment(JsonNode node) {
        return node != null
                && node.isObject()
                && boundedText(node.get("file"), 4_096)
                && node.path("line").canConvertToInt()
                // Line 0 is a comment on the whole file.
                && node.path("line").asInt() >= 0
                && enumText(node.get("type"), Set.of("issue", "suggestion", "note"))
                && boundedText(node.get("body"), MAX_TEXT)
                && optionalEnum(node.get("severity"), Set.of("blocker", "major", "minor", "nit"))
                && optionalEnum(
                        node.get("category"),
                        Set.of(
                                "correctness",
                                "security",
                                "performance",
                                "tests",
                                "maintainability",
                                "compatibility",
                                "style"))
                && optionalEnum(node.get("confidence"), Set.of("low", "medium", "high"))
                && optionalText(node.get("rationale"), MAX_TEXT)
                && optionalText(node.get("suggestedChange"), MAX_SUGGESTED_CHANGE);
    }

    /** Where attached chat text came from: a repository path and optional line range. */
    private static boolean validOptionalContextLocation(JsonNode node) {
        if (node == null || node.isNull()) return true;
        return node.isObject()
                && boundedText(node.get("file"), 4_096)
                && optionalLine(node.get("startLine"))
                && optionalLine(node.get("endLine"))
                && optionalBoolean(node.get("oldSide"));
    }

    private static boolean optionalLine(JsonNode node) {
        return node == null
                || node.isNull()
                || (node.isInt() && node.intValue() >= 0 && node.intValue() <= 10_000_000);
    }

    private static boolean optionalPositiveLine(JsonNode node) {
        return node == null
                || (node.isInt() && node.intValue() >= 1 && node.intValue() <= 10_000_000);
    }

    static boolean validRepoRelativeFile(JsonNode node) {
        return boundedText(node, 4_096) && validRepoRelativeFile(node.textValue());
    }

    static boolean validRepoRelativeFile(String raw) {
        if (raw == null || raw.isEmpty() || raw.length() > 4_096 || raw.indexOf('\0') >= 0) {
            return false;
        }
        if (raw.indexOf('\\') >= 0 || raw.startsWith("/") || raw.endsWith("/")) {
            return false;
        }
        if (raw.length() >= 2 && Character.isLetter(raw.charAt(0)) && raw.charAt(1) == ':') {
            return false;
        }
        String[] segments = raw.split("/", -1);
        for (String segment : segments) {
            if (segment.isEmpty() || ".".equals(segment) || "..".equals(segment)) {
                return false;
            }
        }
        return true;
    }

    private static boolean boundedText(JsonNode node, int maxLength) {
        return node != null && node.isTextual() && node.textValue().length() <= maxLength;
    }

    private static boolean optionalText(JsonNode node, int maxLength) {
        return node == null || boundedText(node, maxLength);
    }

    private static boolean enumText(JsonNode node, Set<String> allowed) {
        return node != null && node.isTextual() && allowed.contains(node.textValue());
    }

    private static boolean optionalEnum(JsonNode node, Set<String> allowed) {
        return node == null || enumText(node, allowed);
    }

    private static boolean optionalBoolean(JsonNode node) {
        return node == null || node.isBoolean();
    }
}
