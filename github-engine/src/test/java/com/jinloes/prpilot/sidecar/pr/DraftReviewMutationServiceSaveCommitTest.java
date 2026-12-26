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
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

class DraftReviewMutationServiceSaveCommitTest extends DraftReviewMutationServiceTestSupport {
    private static final String REVIEWED = "a".repeat(40);
    private static final String HEAD = "b".repeat(40);
    private static final CommentInput COMMENT =
            new CommentInput("a.java", 3, "issue", "Fix.", null, null, null, null, null);

    private final class Client implements DraftReviewMutationService.GitHubRestClient {
        final List<JsonNode> created = new ArrayList<>();
        final List<String> calls = new ArrayList<>();
        boolean reviewedCommitGone;
        ObjectNode pending;

        @Override
        public RestResponse get(String apiBase, String token, String path) {
            if (isReviewList(path)) {
                var list = mapper.createArrayNode();
                if (pending != null) list.add(pending);
                return new RestResponse(200, list.toString());
            }
            var detail = mapper.createObjectNode();
            detail.putObject("head").put("sha", HEAD);
            return new RestResponse(200, detail.toString());
        }

        @Override
        public RestResponse post(String apiBase, String token, String path, String jsonBody) {
            JsonNode request;
            try {
                request = mapper.readTree(jsonBody);
            } catch (IOException exception) {
                throw new AssertionError(exception);
            }
            calls.add("create");
            created.add(request);
            boolean gone = reviewedCommitGone && REVIEWED.equals(request.get("commit_id").asText());
            return gone ? new RestResponse(422, "{}") : new RestResponse(201, "{\"id\":42}");
        }

        @Override
        public RestResponse put(String apiBase, String token, String path, String jsonBody) {
            calls.add("update");
            return new RestResponse(200, "{}");
        }

        @Override
        public RestResponse delete(String apiBase, String token, String path) {
            calls.add("delete");
            return new RestResponse(200, "{}");
        }

        List<String> commits() {
            return created.stream().map(request -> request.get("commit_id").asText()).toList();
        }
    }

    private final Client client = new Client();

    private DraftReviewMutationResult save(List<CommentInput> comments, String commitId) {
        return new DraftReviewMutationService(
                        ignored -> GitHubAuthService.TokenResolution.resolved("token"),
                        client,
                        mapper)
                .save(
                        new DraftReviewMutationService.SaveParams(
                                "https://github.com",
                                "acme",
                                "repo",
                                1,
                                "summary",
                                "COMMENT",
                                comments,
                                List.of(),
                                commitId));
    }

    @Nested
    class Save {
        @Test
        void keepsCommentsOnTheReviewedCommitAfterAPush() {
            assertThat(save(List.of(COMMENT), REVIEWED).status()).isEqualTo("ok");

            assertThat(client.commits()).containsExactly(REVIEWED);
            assertThat(client.created.get(0).get("comments")).hasSize(1);
        }

        @Test
        void usesTheNewestCommitWhenTheReviewedOneIsUnknown() {
            assertThat(save(List.of(COMMENT), null).status()).isEqualTo("ok");
            assertThat(save(List.of(COMMENT), " ").status()).isEqualTo("ok");

            assertThat(client.commits()).containsExactly(HEAD, HEAD);
        }

        @Test
        void updatesADraftInPlaceWhenItIsAlreadyOnTheReviewedCommit() {
            var codec = new DraftReviewCodec(mapper);
            client.pending =
                    mapper.createObjectNode()
                            .put("id", 17)
                            .put("state", "PENDING")
                            .put("commit_id", REVIEWED)
                            .put("body", codec.encodeBody("old summary", "COMMENT", List.of()));

            assertThat(save(List.of(), REVIEWED).reviewId()).isEqualTo("17");

            assertThat(client.calls).containsExactly("update");
        }

        @Test
        void movesCommentsIntoTheTextOnTheNewestCommitWhenAForcePushRemovedTheReviewedOne() {
            client.reviewedCommitGone = true;

            DraftReviewMutationResult result = save(List.of(COMMENT), REVIEWED);

            assertThat(result.status()).isEqualTo("ok");
            assertThat(result.commentsDropped()).isTrue();
            assertThat(client.commits()).containsExactly(REVIEWED, REVIEWED, HEAD);
            assertThat(client.created.get(2).get("comments")).isEmpty();
            assertThat(client.created.get(2).get("body").asText()).contains("- `a.java:3`: Fix.");
        }

        @Test
        void rejectsAMalformedCommitWithoutCallingGitHub() {
            assertThat(save(List.of(COMMENT), "main").status()).isEqualTo("invalid_request");

            assertThat(client.created).isEmpty();
        }
    }
}
