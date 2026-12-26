package com.jinloes.prpilot.sidecar.pr;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.jinloes.prpilot.sidecar.github.GitHubAuthService;
import java.lang.reflect.Proxy;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Owner and repo go into request paths, so every PR service must check them the same way. */
class PullRequestIdentityTest {
    private static final String URL = "https://github.com";
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final GitHubAuthService.TokenResolver NO_TOKEN =
            unused(GitHubAuthService.TokenResolver.class);

    @Test
    void everyServiceRejectsDotOnlyNamesBeforeResolvingAToken() {
        for (String[] identity :
                List.of(
                        new String[] {"..", "widgets"},
                        new String[] {".", "widgets"},
                        new String[] {"acme", ".."},
                        new String[] {"acme", "."})) {
            assertThat(statuses(identity[0], identity[1]))
                    .as("%s/%s", identity[0], identity[1])
                    .allSatisfy(
                            (service, status) -> assertThat(status).isEqualTo("invalid_request"));
        }
    }

    private static Map<String, String> statuses(String owner, String repo) {
        PrDiffService diffs = new PrDiffService(NO_TOKEN, unused(PrDiffService.DiffClient.class));
        DraftReviewMutationService drafts =
                new DraftReviewMutationService(
                        NO_TOKEN,
                        unused(DraftReviewMutationService.GitHubRestClient.class),
                        MAPPER);
        PrSupplementalService supplemental =
                new PrSupplementalService(
                        NO_TOKEN, unused(PrSupplementalService.ApiClient.class), MAPPER);
        return Map.of(
                "detail",
                new PrDetailService(NO_TOKEN, unused(PrDetailService.DetailClient.class))
                        .get(new PrDetailService.PrDetailParams(URL, owner, repo, 1))
                        .status(),
                "diff",
                diffs.get(new PrDiffService.Params(URL, owner, repo, 1, "review")).status(),
                "incremental diff",
                new IncrementalDiffService(
                                new PrReviewStatusService(
                                        unused(PrReviewStatusService.ApiClient.class), MAPPER),
                                diffs)
                        .get(new IncrementalDiffService.Params(URL, owner, repo, 1))
                        .status(),
                "load draft",
                new DraftReviewService(
                                NO_TOKEN,
                                unused(DraftReviewService.PendingReviewClient.class),
                                MAPPER)
                        .load(URL, owner, repo, 1)
                        .status(),
                "save draft",
                drafts.save(
                                new DraftReviewMutationService.SaveParams(
                                        URL, owner, repo, 1, "s", "APPROVE", List.of(), List.of(),
                                        null))
                        .status(),
                "submit draft",
                drafts.submit(
                                new DraftReviewMutationService.SubmitParams(
                                        URL, owner, repo, 1, "42", "APPROVE", ""))
                        .status(),
                "delete draft",
                drafts.delete(
                                new DraftReviewMutationService.DeleteParams(
                                        URL, owner, repo, 1, "42"))
                        .status(),
                "existing reviews",
                supplemental
                        .existingReviews(
                                new PrSupplementalService.IdentityParams(URL, owner, repo, 1))
                        .status());
    }

    private static <T> T unused(Class<T> type) {
        return type.cast(
                Proxy.newProxyInstance(
                        type.getClassLoader(),
                        new Class<?>[] {type},
                        (proxy, method, arguments) -> {
                            throw new AssertionError(
                                    "Called before the identity was checked: " + method.getName());
                        }));
    }
}
