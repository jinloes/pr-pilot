package com.jinloes.prpilot.ui;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.intellij.openapi.project.Project;
import com.jinloes.prpilot.model.PullRequest;
import com.jinloes.prpilot.model.ReviewProvider;
import com.jinloes.prpilot.services.IntellijGitHubService;
import com.jinloes.prpilot.services.PendingReviewIndex;
import com.jinloes.prpilot.settings.PluginSettings;
import com.jinloes.prpilot.sidecar.pr.PrListResult;
import com.jinloes.prpilot.sidecar.pr.PrListService;
import com.jinloes.prpilot.sidecar.pr.PullRequestSummary;
import com.jinloes.prpilot.sidecar.pr.StarredReposResult;
import com.jinloes.prpilot.sidecar.repo.DetectResult;
import com.jinloes.prpilot.sidecar.repo.DetectStatus;
import com.jinloes.prpilot.sidecar.repo.RepositoryId;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.apache.commons.io.file.PathUtils;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

class PrListLoadingTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final List<Runnable> pool = new ArrayList<>();
    private final List<Object> messages = new ArrayList<>();
    private final List<PrListService.PrListParams> searches = new ArrayList<>();
    private String failingState;
    private Path home;
    private FakeIde ide;
    private WebviewPanel panel;

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createTempDirectory("pr-pilot-list-");
        PluginSettings settings = new PluginSettings();
        // The only provider whose setup probe never starts a process.
        settings.setReviewProvider(ReviewProvider.ANTIGRAVITY);
        ide =
                new FakeIde(
                        Map.of(
                                PluginSettings.class,
                                settings,
                                IntellijGitHubService.class,
                                FakeIde.gitHub(
                                        (proxy, method, args) ->
                                                switch (method.getName()) {
                                                    case "detectRepo" ->
                                                            new DetectResult(
                                                                    DetectStatus.FOUND,
                                                                    new RepositoryId(
                                                                            "acme", "widget"));
                                                    case "listStarredRepositories" ->
                                                            new StarredReposResult(
                                                                    "ok", "", 200, false,
                                                                    List.of());
                                                    case "listPullRequests" ->
                                                            search(
                                                                    (PrListService.PrListParams)
                                                                            args[0]);
                                                    default ->
                                                            throw new AssertionError(
                                                                    "Unexpected engine call "
                                                                            + method);
                                                })),
                        pool::add);
        panel =
                new WebviewPanel(
                        null,
                        new PendingReviewIndex(home.resolve("pending-prs.json")),
                        null,
                        Runnable::run,
                        () -> "",
                        messages::add,
                        () -> false);
        PRToolWindowFactory.wireWebviewLoading(
                FakeIde.proxy(
                        Project.class,
                        (proxy, method, args) ->
                                method.getName().equals("isDisposed") ? false : null),
                panel);
    }

    @AfterEach
    void tearDown() throws Exception {
        ide.close();
        PathUtils.deleteDirectory(home);
    }

    private PrListResult search(PrListService.PrListParams params) {
        searches.add(params);
        if (params.state().equals(failingState)) {
            return new PrListResult("network_error", "offline", null, 50, false, false, List.of());
        }
        var row =
                new PullRequestSummary(
                        1, params.state(), "acme", "widget", "alice", "2026-01-01", "", false);
        return new PrListResult("ok", "", "query", 50, false, true, List.of(row));
    }

    private void refresh(Map<String, String> filters) throws Exception {
        var message = MAPPER.createObjectNode().put("protocolVersion", 1).put("type", "refreshPRs");
        filters.forEach(message::put);
        panel.handleIncoming(message.toString());
    }

    @Nested
    class WireWebviewLoading {
        @Test
        void dropsAnOlderSearchThatFinishesAfterANewerOne() throws Exception {
            refresh(Map.of("state", "open"));
            refresh(Map.of("state", "closed"));

            pool.get(1).run();
            pool.get(0).run();

            assertThat(panel.cachedPRs).extracting(PullRequest::getTitle).containsExactly("closed");
            assertThat(messages).hasSize(1);
        }

        @Test
        void dropsTheFailureOfAnOlderSearch() throws Exception {
            failingState = "open";
            refresh(Map.of("state", "open"));
            refresh(Map.of("state", "closed"));

            pool.get(1).run();
            pool.get(0).run();

            assertThat(messages).hasSize(1);
        }

        @Test
        void keepsTheStateAndScopeWhenARefreshNamesNone() throws Exception {
            refresh(Map.of("state", "closed", "searchScope", "authored"));
            refresh(Map.of());

            pool.forEach(Runnable::run);

            assertThat(searches)
                    .extracting(PrListService.PrListParams::state)
                    .containsExactly("closed", "closed");
            assertThat(searches.get(1).searchScope()).isEqualTo("authored");
        }
    }
}
