package com.jinloes.prpilot.ui;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.jinloes.prpilot.model.PullRequest;
import com.jinloes.prpilot.model.ReviewResult;
import com.jinloes.prpilot.services.DraftRecoveryStore;
import com.jinloes.prpilot.services.IntellijGitHubService;
import com.jinloes.prpilot.services.PendingReviewIndex;
import com.jinloes.prpilot.settings.PluginSettings;
import com.jinloes.prpilot.sidecar.pr.DraftReviewCodec;
import com.jinloes.prpilot.sidecar.pr.DraftReviewMutationResult;
import com.jinloes.prpilot.sidecar.pr.DraftReviewMutationService;
import com.jinloes.prpilot.sidecar.pr.DraftReviewResult;
import com.jinloes.prpilot.sidecar.pr.ExistingReviewsResult;
import com.jinloes.prpilot.sidecar.pr.PrDetail;
import com.jinloes.prpilot.sidecar.pr.PrDetailResult;
import com.jinloes.prpilot.sidecar.pr.PrDiffResult;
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

class WebviewPrSelectionControllerTest {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final DraftReviewResult NO_DRAFT =
            new DraftReviewResult("none", "", null, null, null);
    private static final PrDiffResult DIFF =
            new PrDiffResult("ok", "", "diff text", false, 250_000);

    private final List<JsonNode> messages = new ArrayList<>();
    private Path home;
    private FakeIde ide;
    private PendingReviewIndex index;
    private WebviewPanel panel;

    private final List<DraftReviewMutationService.SaveParams> saves = new ArrayList<>();
    private String head;
    private boolean merged;
    private DraftReviewResult draft = NO_DRAFT;
    private PrDiffResult diff = DIFF;
    private Runnable duringDraftLoad = () -> {};

    @BeforeEach
    void setUp() throws Exception {
        home = Files.createTempDirectory("pr-pilot-selection-");
        index = new PendingReviewIndex(home.resolve("pending-prs.json"));
        PluginSettings settings = new PluginSettings();
        ide = new FakeIde(Map.of(PluginSettings.class, settings), Runnable::run);
        var pr = new PullRequest("Title", "", "acme", "widget", 42, "", "alice", "");
        panel =
                new WebviewPanel(
                        null,
                        index,
                        null,
                        Runnable::run,
                        () -> "",
                        message -> messages.add(MAPPER.valueToTree(message)),
                        () -> false);
        panel.cachedPRs = List.of(pr);
        set("ghSvc", service());
        set("draftRecoveryStore", new DraftRecoveryStore());
    }

    @AfterEach
    void tearDown() throws Exception {
        ide.close();
        PathUtils.deleteDirectory(home);
    }

    private void set(String name, Object value) throws Exception {
        var field = WebviewPanel.class.getDeclaredField(name);
        field.setAccessible(true);
        field.set(panel, value);
    }

    private IntellijGitHubService service() throws Exception {
        return FakeIde.gitHub(
                (proxy, method, args) ->
                        switch (method.getName()) {
                            case "getPullRequestDetail" -> detail();
                            case "getPullRequestDiff" -> diff;
                            case "getDraftReview" -> {
                                duringDraftLoad.run();
                                yield draft;
                            }
                            case "getExistingReviews" -> new ExistingReviewsResult("ok", "", "");
                            case "deleteDraftReview" ->
                                    new DraftReviewMutationResult("ok", "", null, false, false);
                                // Best-effort background prefetch; its failures are
                                // ignored.
                            case "getCommits", "getLinkedIssues", "detectRepo" ->
                                    throw new IllegalStateException("offline");
                            case "saveDraftReview" -> {
                                saves.add((DraftReviewMutationService.SaveParams) args[0]);
                                yield new DraftReviewMutationResult("ok", "", "18", false, false);
                            }
                            default -> throw new AssertionError("Unexpected engine call " + method);
                        });
    }

    private PrDetailResult detail() {
        var headCommit = head == null ? null : new PrDetail.Head(head, "fix", "acme/widget", null);
        return new PrDetailResult(
                "ok",
                "",
                new PrDetail(merged, "Title", "", headCommit, "acme/widget", "e".repeat(40)));
    }

    private static DraftReviewResult draftWith(DraftReviewCodec.LineComment comment) {
        return new DraftReviewResult(
                "ok",
                "",
                "17",
                "a".repeat(40),
                new DraftReviewCodec.DecodedReview("Summary", "COMMENT", List.of(comment), false));
    }

    private static final DraftReviewCodec.LineComment COMMENT =
            new DraftReviewCodec.LineComment(
                    "A.java", 3, "note", "Body", null, null, null, null, null);

    private JsonNode selectPr() {
        panel.handleSelectPR(42, "acme", "widget");
        return messages.get(messages.size() - 1);
    }

    @Nested
    class HandleSelectPR {
        @Test
        void removesTheDraftEntryOfAMergedPullRequest() {
            index.add("acme", "widget", 42, "Title", "sha");
            merged = true;

            assertThat(selectPr().path("prState").asText()).isEqualTo("MERGED");
            assertThat(index.listResult().entries()).isEmpty();
        }

        @Test
        void removesTheDraftEntryWhenGitHubNoLongerHasTheDraft() {
            index.add("acme", "widget", 42, "Title", "sha");
            index.add("acme", "other", 42, "Title", "sha");

            assertThat(selectPr().path("prState").asText()).isEqualTo("NO_DRAFT");
            assertThat(index.listResult().entries())
                    .extracting(PendingReviewIndex.Entry::repo)
                    .containsExactly("other");
        }

        @Test
        void keepsTheEntryOfADraftSavedWhileThePullRequestLoads() {
            index.add("acme", "widget", 42, "Title", "old");
            duringDraftLoad = () -> index.add("acme", "widget", 42, "Title", "new");

            selectPr();

            assertThat(index.listResult().entries())
                    .extracting(PendingReviewIndex.Entry::headSha)
                    .containsExactly("new");
        }

        @Test
        void keepsTheEntryWhenTheDraftIsStillOnGitHubOrCannotBeRead() {
            index.add("acme", "widget", 42, "Title", "sha");

            draft = draftWith(COMMENT);
            assertThat(selectPr().path("prState").asText()).isEqualTo("DRAFT_PRESENT");
            assertThat(index.listResult().entries()).hasSize(1);

            draft = new DraftReviewResult("network_error", "offline", null, null, null);
            assertThat(selectPr().path("type").asText()).isEqualTo("reviewError");
            assertThat(index.listResult().entries()).hasSize(1);
        }

        @Test
        void reportsAFailedDiffInsteadOfShowingTheDraftWithoutIt() {
            draft = draftWith(COMMENT);
            diff = new PrDiffResult("network_error", "offline network", null, false, 0);

            JsonNode message = selectPr();

            assertThat(message.path("type").asText()).isEqualTo("reviewError");
            assertThat(message.path("prKey").asText()).isEqualTo("acme/widget#42");
            assertThat(message.path("message").asText()).contains("load the pull request diff");
        }

        @Test
        void showsAMergedPullRequestEvenWhenItsDiffFails() {
            merged = true;
            diff = new PrDiffResult("network_error", "offline network", null, false, 0);

            assertThat(selectPr().path("prState").asText()).isEqualTo("MERGED");
        }
    }

    @Nested
    class HandleSaveDraft {
        private void save(long saveId) {
            panel.handleSaveDraft(
                    42,
                    "acme",
                    "widget",
                    saveId,
                    new ReviewResult("Summary", "COMMENT", List.of()),
                    null,
                    List.of());
        }

        @Test
        void savesOnTheCommitWhoseDiffWasShownEvenAfterAPushAndASwitch() {
            head = "a".repeat(40);
            selectPr();

            head = "c".repeat(40);
            save(1);
            panel.activePR = null;
            save(2);

            assertThat(saves)
                    .extracting(DraftReviewMutationService.SaveParams::commitId)
                    .containsExactly("a".repeat(40), "a".repeat(40));
            assertThat(index.listResult().entries())
                    .extracting(PendingReviewIndex.Entry::headSha)
                    .containsExactly("a".repeat(40));

            selectPr();
            save(3);
            assertThat(saves.get(2).commitId()).isEqualTo("c".repeat(40));
        }

        @Test
        void leavesTheCommitToTheEngineWhenTheDiffMovedWhileLoading() {
            head = "a".repeat(40);
            duringDraftLoad = () -> head = "c".repeat(40);
            selectPr();

            save(1);

            assertThat(saves.get(0).commitId()).isNull();
        }
    }
}
