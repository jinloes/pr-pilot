package com.jinloes.prpilot.sidecar.pr;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.jinloes.prpilot.sidecar.github.GitHubAuthService;
import com.jinloes.prpilot.sidecar.pr.DraftReviewMutationService.CommentInput;
import com.jinloes.prpilot.sidecar.pr.DraftReviewMutationService.RestResponse;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class DraftReviewMutationServiceSaveFallbackTest extends DraftReviewMutationServiceTestSupport {
    private final class FallbackClient implements DraftReviewMutationService.GitHubRestClient {
        final ObjectNode pending =
                mapper.createObjectNode()
                        .put("id", 7)
                        .put("state", "PENDING")
                        .put("commit_id", "abc123");
        final List<String> writes = new ArrayList<>();
        String published;

        private JsonNode payload(String json) {
            try {
                return mapper.readTree(json);
            } catch (IOException e) {
                throw new AssertionError(e);
            }
        }

        @Override
        public RestResponse get(String base, String token, String path) {
            if (isReviewList(path)) {
                var list = mapper.createArrayNode();
                if (pending.has("body")) list.add(pending);
                return new RestResponse(200, list.toString());
            }
            if (path.endsWith("/reviews/7")) return new RestResponse(200, pending.toString());
            return new RestResponse(200, "{\"head\":{\"sha\":\"abc123\"}}");
        }

        @Override
        public RestResponse post(String base, String token, String path, String json) {
            JsonNode request = payload(json);
            if (path.endsWith("/reviews/7/events")) {
                writes.add("submit");
                published = request.get("body").asText();
                return new RestResponse(200, "{}");
            }
            int count = request.get("comments").size();
            writes.add("create:" + count);
            if (count > 0) return new RestResponse(422, "{}");
            pending.set("body", request.get("body"));
            return new RestResponse(201, pending.toString());
        }

        @Override
        public RestResponse put(String base, String token, String path, String json) {
            writes.add("update");
            pending.set("body", payload(json).get("body"));
            return new RestResponse(200, pending.toString());
        }

        @Override
        public RestResponse delete(String base, String token, String path) {
            throw new AssertionError("An unchanged fallback must not be replaced");
        }
    }

    @Nested
    class Save {
        @ParameterizedTest
        @CsvSource({"false,", "true,", "false,''", "true,''"})
        void preservesFallbackThroughRetryMetadataUpdateAndSubmit(boolean mixed, String missing) {
            var client = new FallbackClient();
            var service =
                    new DraftReviewMutationService(
                            ignored -> GitHubAuthService.TokenResolution.resolved("token"),
                            client,
                            mapper);
            var inline =
                    new CommentInput(
                            "a.java",
                            3,
                            "issue",
                            "Detached.",
                            missing,
                            missing,
                            missing,
                            missing,
                            null);
            var orphan =
                    new CommentInput(
                            "b.java", 5, "note", "Known orphan.", null, null, null, null, null);
            var params =
                    saveParams(
                            mixed ? List.of(inline, orphan) : List.of(inline),
                            mixed ? List.of(orphan) : List.of());
            var first = service.save(params);
            assertThat(first.commentsDropped()).isTrue();
            assertThat(first.reviewId()).isEqualTo("7");
            assertThat(service.save(params)).isEqualTo(first);
            assertThat(client.writes).containsExactly("create:1", "create:0");

            var changed =
                    new DraftReviewMutationService.SaveParams(
                            params.baseUrl(),
                            params.owner(),
                            params.repo(),
                            params.number(),
                            "Updated",
                            "COMMENT",
                            params.lineComments(),
                            params.orphans(),
                            params.commitId());
            assertThat(service.save(changed)).isEqualTo(first);
            var decoded =
                    new DraftReviewCodec(mapper)
                            .decode(client.pending.get("body").asText(), List.of());
            assertThat(decoded.summary()).isEqualTo("Updated");
            assertThat(decoded.verdict()).isEqualTo("COMMENT");
            var submitted =
                    service.submit(
                            new DraftReviewMutationService.SubmitParams(
                                    params.baseUrl(),
                                    params.owner(),
                                    params.repo(),
                                    params.number(),
                                    "7",
                                    "COMMENT",
                                    "Reviewed"));
            assertThat(submitted.status()).isEqualTo("ok");
            assertThat(client.writes).containsExactly("create:1", "create:0", "update", "submit");
            assertThat(client.published)
                    .containsOnlyOnce("Detached.")
                    .doesNotContain("<!--", "Updated");
            if (mixed) assertThat(client.published).containsOnlyOnce("Known orphan.");
        }

        @Test
        void fallsBackToBodyOnlyReviewWhenCommentsAre422() throws Exception {
            AtomicInteger commentAttempts = new AtomicInteger();
            List<String> createdBodies = new ArrayList<>();
            List<String> updatedBodies = new ArrayList<>();
            DraftReviewMutationService.GitHubRestClient client =
                    new DraftReviewMutationService.GitHubRestClient() {
                        @Override
                        public DraftReviewMutationService.RestResponse get(
                                String apiBase, String token, String path) {
                            if (isReviewList(path)) {
                                return new DraftReviewMutationService.RestResponse(200, "[]");
                            }
                            return new DraftReviewMutationService.RestResponse(
                                    200, "{\"head\":{\"sha\":\"abc123\"}}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse post(
                                String apiBase, String token, String path, String jsonBody) {
                            if (path.endsWith("/comments")) {
                                commentAttempts.incrementAndGet();
                                return new DraftReviewMutationService.RestResponse(422, "{}");
                            }
                            if (path.endsWith("/reviews") && jsonBody.contains("\"comments\":[]")) {
                                createdBodies.add(jsonBody);
                                return new DraftReviewMutationService.RestResponse(
                                        200, "{\"id\":7}");
                            }
                            return new DraftReviewMutationService.RestResponse(422, "{}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse put(
                                String apiBase, String token, String path, String jsonBody) {
                            updatedBodies.add(jsonBody);
                            return new DraftReviewMutationService.RestResponse(200, "{}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse delete(
                                String apiBase, String token, String path) {
                            return new DraftReviewMutationService.RestResponse(200, "{}");
                        }
                    };
            DraftReviewMutationService service =
                    new DraftReviewMutationService(
                            ignored -> GitHubAuthService.TokenResolution.resolved("secret-token"),
                            client,
                            mapper);

            DraftReviewMutationResult result =
                    service.save(
                            saveParams(
                                    List.of(
                                            new DraftReviewMutationService.CommentInput(
                                                    "a.java", 3, "issue", "fix", null, null, null,
                                                    null, null)),
                                    List.of()));

            assertThat(result.status()).isEqualTo("ok");
            assertThat(result.reviewId()).isEqualTo("7");
            assertThat(result.commentsDropped()).isTrue();
            assertThat(result.recoveryRequired()).isFalse();
            assertThat(commentAttempts.get()).isZero();
            assertThat(createdBodies).hasSize(1);
            String updatedBody = mapper.readTree(createdBodies.get(0)).path("body").asText();
            assertThat(updatedBody).contains("- `a.java:3`: fix");
            DraftReviewCodec.DecodedReview decoded =
                    new DraftReviewCodec(mapper).decode(updatedBody, List.of());
            assertThat(decoded.lineComments())
                    .extracting(DraftReviewCodec.LineComment::body)
                    .containsExactly("fix");
            assertThat(updatedBodies).isEmpty();
        }

        @Test
        void preservesEveryCommentInBodyOnlyFallback() throws Exception {
            List<String> createdBodies = new ArrayList<>();
            List<String> updatedBodies = new ArrayList<>();
            DraftReviewMutationService.GitHubRestClient client =
                    new DraftReviewMutationService.GitHubRestClient() {
                        @Override
                        public DraftReviewMutationService.RestResponse get(
                                String apiBase, String token, String path) {
                            return isReviewList(path)
                                    ? new DraftReviewMutationService.RestResponse(200, "[]")
                                    : new DraftReviewMutationService.RestResponse(
                                            200, "{\"head\":{\"sha\":\"abc123\"}}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse post(
                                String apiBase, String token, String path, String jsonBody) {
                            if (path.endsWith("/comments")) {
                                return jsonBody.contains("bad")
                                        ? new DraftReviewMutationService.RestResponse(422, "{}")
                                        : new DraftReviewMutationService.RestResponse(201, "{}");
                            }
                            createdBodies.add(jsonBody);
                            return jsonBody.contains("\"comments\":[]")
                                    ? new DraftReviewMutationService.RestResponse(201, "{\"id\":7}")
                                    : new DraftReviewMutationService.RestResponse(422, "{}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse put(
                                String apiBase, String token, String path, String jsonBody) {
                            updatedBodies.add(jsonBody);
                            return new DraftReviewMutationService.RestResponse(200, "{}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse delete(
                                String apiBase, String token, String path) {
                            return new DraftReviewMutationService.RestResponse(200, "{}");
                        }
                    };
            DraftReviewMutationService service =
                    new DraftReviewMutationService(
                            ignored -> GitHubAuthService.TokenResolution.resolved("secret-token"),
                            client,
                            mapper);

            DraftReviewMutationResult result =
                    service.save(
                            saveParams(
                                    List.of(
                                            new DraftReviewMutationService.CommentInput(
                                                    "good.java",
                                                    3,
                                                    "issue",
                                                    "good",
                                                    null,
                                                    null,
                                                    null,
                                                    null,
                                                    null),
                                            new DraftReviewMutationService.CommentInput(
                                                    "bad.java",
                                                    4,
                                                    "issue",
                                                    "bad",
                                                    null,
                                                    null,
                                                    null,
                                                    null,
                                                    null)),
                                    List.of()));

            assertThat(result.status()).isEqualTo("ok");
            assertThat(result.commentsDropped()).isTrue();
            assertThat(createdBodies).hasSize(2);
            assertThat(
                            new DraftReviewCodec(mapper)
                                    .decode(
                                            mapper.readTree(createdBodies.get(1))
                                                    .path("body")
                                                    .asText(),
                                            List.of())
                                    .lineComments())
                    .extracting(DraftReviewCodec.LineComment::body)
                    .containsExactly("good", "bad");
            assertThat(mapper.readTree(createdBodies.get(1)).path("body").asText())
                    .contains("good.java:3", "bad.java:4");
            assertThat(updatedBodies).isEmpty();
        }

        @Test
        void marksFailedReplacementAsLocallyRecoverable() {
            List<String> deletedPaths = new ArrayList<>();
            DraftReviewMutationService.GitHubRestClient client =
                    new DraftReviewMutationService.GitHubRestClient() {
                        @Override
                        public DraftReviewMutationService.RestResponse get(
                                String apiBase, String token, String path) {
                            return isReviewList(path)
                                    ? new DraftReviewMutationService.RestResponse(
                                            200,
                                            "[{\"id\":9,\"state\":\"PENDING\",\"body\":\"old\"}]")
                                    : new DraftReviewMutationService.RestResponse(
                                            200, "{\"head\":{\"sha\":\"abc123\"}}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse post(
                                String apiBase, String token, String path, String jsonBody) {
                            return new DraftReviewMutationService.RestResponse(500, "{}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse put(
                                String apiBase, String token, String path, String jsonBody) {
                            throw new AssertionError("finalization should not run");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse delete(
                                String apiBase, String token, String path) {
                            deletedPaths.add(path);
                            return new DraftReviewMutationService.RestResponse(204, "");
                        }
                    };
            DraftReviewMutationService service =
                    new DraftReviewMutationService(
                            ignored -> GitHubAuthService.TokenResolution.resolved("secret-token"),
                            client,
                            mapper);

            DraftReviewMutationResult result =
                    service.save(
                            saveParams(
                                    List.of(
                                            new DraftReviewMutationService.CommentInput(
                                                    "a.java",
                                                    3,
                                                    "issue",
                                                    "unexpected",
                                                    null,
                                                    null,
                                                    null,
                                                    null,
                                                    null)),
                                    List.of()));

            assertThat(result.status()).isEqualTo("api_failed");
            assertThat(result.recoveryRequired()).isTrue();
            assertThat(deletedPaths).containsExactly("/repos/acme/repo/pulls/1/reviews/9");
        }

        @Test
        void updatesBodyInPlaceWhenCommentsAreUnchanged() {
            List<String> putPaths = new ArrayList<>();
            DraftReviewCodec codec = new DraftReviewCodec(mapper);
            String oldBody =
                    codec.encodeBody(
                            "old summary",
                            "APPROVE",
                            List.of(
                                    new DraftReviewCodec.LineComment(
                                            "a.java", 3, "issue", "fix", null, null, null, null,
                                            null)));
            DraftReviewMutationService.GitHubRestClient client =
                    new DraftReviewMutationService.GitHubRestClient() {
                        @Override
                        public DraftReviewMutationService.RestResponse get(
                                String apiBase, String token, String path) {
                            if (isReviewList(path)) {
                                try {
                                    return new DraftReviewMutationService.RestResponse(
                                            200,
                                            mapper.writeValueAsString(
                                                    List.of(
                                                            java.util.Map.of(
                                                                    "id",
                                                                    7,
                                                                    "state",
                                                                    "PENDING",
                                                                    "commit_id",
                                                                    "abc123",
                                                                    "body",
                                                                    oldBody))));
                                } catch (Exception exception) {
                                    throw new AssertionError(exception);
                                }
                            }
                            return new DraftReviewMutationService.RestResponse(
                                    200, "{\"head\":{\"sha\":\"abc123\"}}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse post(
                                String apiBase, String token, String path, String jsonBody) {
                            throw new AssertionError("body-only update should not create a review");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse put(
                                String apiBase, String token, String path, String jsonBody) {
                            putPaths.add(path);
                            return new DraftReviewMutationService.RestResponse(200, "{}");
                        }

                        @Override
                        public DraftReviewMutationService.RestResponse delete(
                                String apiBase, String token, String path) {
                            throw new AssertionError("body-only update should not delete a review");
                        }
                    };
            DraftReviewMutationService service =
                    new DraftReviewMutationService(
                            ignored -> GitHubAuthService.TokenResolution.resolved("secret-token"),
                            client,
                            mapper);

            DraftReviewMutationResult result =
                    service.save(
                            saveParams(
                                    List.of(
                                            new DraftReviewMutationService.CommentInput(
                                                    "a.java", 3, "issue", "fix", null, null, null,
                                                    null, null)),
                                    List.of()));

            assertThat(result.status()).isEqualTo("ok");
            assertThat(result.reviewId()).isEqualTo("7");
            assertThat(putPaths).containsExactly("/repos/acme/repo/pulls/1/reviews/7");
        }
    }
}
