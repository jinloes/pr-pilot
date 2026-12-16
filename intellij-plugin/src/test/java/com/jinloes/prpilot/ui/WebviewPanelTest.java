package com.jinloes.prpilot.ui;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.jinloes.prpilot.model.ChatMessage;
import com.jinloes.prpilot.model.PullRequest;
import com.jinloes.prpilot.model.ReviewProvider;
import com.jinloes.prpilot.review.GitWorktreeService;
import com.jinloes.prpilot.services.IntellijClaudeService;
import com.jinloes.prpilot.services.IntellijGitHubService;
import com.jinloes.prpilot.sidecar.pr.PrDiffService;
import java.awt.BorderLayout;
import java.awt.Rectangle;
import java.io.File;
import java.io.IOException;
import java.nio.file.FileSystemException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import javax.swing.JPanel;
import org.apache.commons.io.file.PathUtils;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

class WebviewPanelTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    @Nested
    class DraftMutations {
        @Test
        void serializesByReceiptEvenWhenThePoolRunsNewestFirst() {
            List<Runnable> pool = new ArrayList<>();
            var queue = new WebviewBridgeHandler.DraftMutations(pool::add);
            List<String> writes = new ArrayList<>();
            queue.enqueue("saveDraft", () -> writes.add("A"));
            queue.enqueue("saveDraft", () -> writes.add("B"));
            assertThat(writes).isEmpty();
            while (!pool.isEmpty()) pool.removeLast().run();
            assertThat(writes).containsExactly("A", "B");
        }

        @Test
        void independentPanelsProgressAndFailedSaveDoesNotBlockSubmitOrDelete() {
            List<Runnable> pool = new ArrayList<>();
            var first = new WebviewBridgeHandler.DraftMutations(pool::add);
            var second = new WebviewBridgeHandler.DraftMutations(pool::add);
            List<String> writes = new ArrayList<>();
            first.enqueue(
                    "saveDraft",
                    () -> {
                        writes.add("save");
                        throw new IllegalStateException("Failed save");
                    });
            first.enqueue("submitReview", () -> writes.add("submit"));
            first.enqueue("deleteDraft", () -> writes.add("delete"));
            second.enqueue("saveDraft", () -> writes.add("other"));
            assertThat(pool).hasSize(2);
            pool.removeLast().run();
            assertThat(writes).containsExactly("other");
            while (!pool.isEmpty()) pool.removeFirst().run();
            assertThat(writes).containsExactly("other", "save", "submit", "delete");
        }
    }

    @Nested
    class MessagePublication {

        @Test
        void disposalWinningTheLifecycleLockSuppressesTheBrowserCall() throws Exception {
            Object lifecycleLock = new Object();
            AtomicBoolean disposed = new AtomicBoolean();
            AtomicInteger browserCalls = new AtomicInteger();
            CountDownLatch readyToPublish = new CountDownLatch(1);
            CountDownLatch publish = new CountDownLatch(1);
            Thread publisher =
                    new Thread(
                            () -> {
                                readyToPublish.countDown();
                                try {
                                    publish.await();
                                } catch (InterruptedException exception) {
                                    Thread.currentThread().interrupt();
                                    return;
                                }
                                WebviewPanel.publishIfActive(
                                        lifecycleLock,
                                        disposed::get,
                                        browserCalls::incrementAndGet);
                            });
            publisher.start();
            assertThat(readyToPublish.await(1, TimeUnit.SECONDS)).isTrue();

            synchronized (lifecycleLock) {
                disposed.set(true);
            }
            publish.countDown();
            publisher.join(TimeUnit.SECONDS.toMillis(1));

            assertThat(publisher.isAlive()).isFalse();
            assertThat(browserCalls).hasValue(0);
        }
    }

    @Nested
    class IsCurrentChat {

        private final PullRequest pr =
                new PullRequest("title", "", "acme", "platform", 7, "", "a", "");

        @Test
        void acceptsMatchingSelectionAndChatId() {
            assertThat(PrChatController.isCurrentChat(pr, 3, 9, "acme/platform#7", 3, 9)).isTrue();
        }

        @Test
        void rejectsOlderChatOrSelection() {
            assertThat(PrChatController.isCurrentChat(pr, 3, 10, "acme/platform#7", 3, 9))
                    .isFalse();
            assertThat(PrChatController.isCurrentChat(pr, 4, 9, "acme/platform#7", 3, 9)).isFalse();
        }
    }

    @Nested
    class OperationServiceOwnership {

        @Test
        void createsDistinctProviderOwnersForTheSameWorktree() {
            File worktree = new File("/tmp/pr-pilot-test-worktree");

            IntellijClaudeService first = WebviewPanel.serviceForWorktree(worktree);
            IntellijClaudeService second = WebviewPanel.serviceForWorktree(worktree);

            assertThat(second).isNotSameAs(first);
        }
    }

    @Nested
    class CanPersistDraft {
        @Test
        void activePrMayUseHostState() {
            assertThat(WebviewPanel.canPersistDraft(true, false)).isTrue();
        }

        @Test
        void outgoingPrRequiresExplicitResult() {
            assertThat(WebviewPanel.canPersistDraft(false, true)).isTrue();
            assertThat(WebviewPanel.canPersistDraft(false, false)).isFalse();
        }
    }

    @Nested
    class DraftLoadedSerialization {

        @Test
        void includesBoundedAndValidationDiffsInNoDraftMessage() {
            var message =
                    new WebviewBridgeMessages.DraftLoadedMsg(
                            "draftLoaded",
                            "acme/platform#42",
                            "NO_DRAFT",
                            null,
                            null,
                            "bounded diff",
                            "full validation diff",
                            false,
                            false,
                            false,
                            "",
                            new WebviewBridgeMessages.ProviderReadinessDto("claude", true, "Ready"),
                            true,
                            "API PRs precede service PRs.");

            var json = MAPPER.valueToTree(message);

            assertThat(json.path("intellijAssistedEnabled").isBoolean()).isTrue();
            assertThat(json.path("intellijAssistedEnabled").asBoolean()).isTrue();
            assertThat(json.path("repositoryInstructions").asText())
                    .isEqualTo("API PRs precede service PRs.");

            assertThat(json.has("reviewId")).isFalse();
            assertThat(json.has("result")).isFalse();
            assertThat(json.path("diff").asText()).isEqualTo("bounded diff");
            assertThat(json.path("validationDiff").asText()).isEqualTo("full validation diff");
        }

        @Test
        void omitsAbsentOptionalFieldsFromMergedMessage() {
            var message =
                    new WebviewBridgeMessages.DraftLoadedMsg(
                            "draftLoaded",
                            "acme/platform#42",
                            "MERGED",
                            null,
                            null,
                            null,
                            null,
                            false,
                            false,
                            false,
                            "PR is merged.",
                            new WebviewBridgeMessages.ProviderReadinessDto(
                                    "copilot", true, "Ready"),
                            false,
                            null);

            var json = MAPPER.valueToTree(message);
            assertThat(json.has("repositoryInstructions")).isFalse();

            assertThat(json.path("intellijAssistedEnabled").isBoolean()).isTrue();
            assertThat(json.path("intellijAssistedEnabled").asBoolean()).isFalse();

            assertThat(json.has("reviewId")).isFalse();
            assertThat(json.has("result")).isFalse();
            assertThat(json.has("diff")).isFalse();
            assertThat(json.has("validationDiff")).isFalse();
        }
    }

    @Nested
    class PrListSerialization {

        @Test
        void carriesTheIntellijAssistedSettingForPrAgnosticUi() throws Exception {
            var f = new WebviewPanelFixture();
            for (boolean enabled : new boolean[] {false, true}) {
                f.assistedEnabled = enabled;

                var json =
                        MAPPER.valueToTree(
                                f.panel.prListMessage(List.of(), "acme/widget", null, null));

                assertThat(json.path("type").asText()).isEqualTo("prListLoaded");
                assertThat(json.path("intellijAssistedEnabled").isBoolean()).isTrue();
                assertThat(json.path("intellijAssistedEnabled").asBoolean()).isEqualTo(enabled);
            }
        }
    }

    @Nested
    class CancelChat {

        private final List<ReviewProvider> cancelled = new ArrayList<>();
        private final IntellijClaudeService chatService =
                new IntellijClaudeService() {
                    @Override
                    public void cancelCurrentRequest(ReviewProvider provider) {
                        cancelled.add(provider);
                    }
                };

        private Object field(WebviewPanelFixture f, String name) throws Exception {
            var field = PrChatController.class.getDeclaredField(name);
            field.setAccessible(true);
            return field.get(f.panel.chatController());
        }

        private WebviewPanelFixture fixtureWithActiveChat(String operationId) throws Exception {
            var f = new WebviewPanelFixture();
            f.field(
                    "chatHistory",
                    List.of(
                            new ChatMessage(ChatMessage.Role.USER, "Q"),
                            new ChatMessage(ChatMessage.Role.ASSISTANT, "A")));
            f.field("activeChatOperationId", operationId);
            f.field("activeChatService", chatService);
            f.field("activeChatProvider", ReviewProvider.COPILOT);
            f.field("activeChatId", 7L);
            return f;
        }

        @Test
        void stopsTheOwningAnswerAndKeepsConversationHistory() throws Exception {
            var f = fixtureWithActiveChat("chat-1");
            Object history = field(f, "chatHistory");

            f.send("cancelChat", "chat-1", Map.of());

            assertThat(cancelled).containsExactly(ReviewProvider.COPILOT);
            assertThat(field(f, "chatHistory")).isSameAs(history);
            assertThat(field(f, "activeChatOperationId")).isNull();
            assertThat((long) field(f, "activeChatId")).isNotEqualTo(7L);
            assertThat(f.messages).isEmpty();
        }

        @Test
        void ignoresAStopForAnOperationItDoesNotOwn() throws Exception {
            var f = fixtureWithActiveChat("chat-1");

            f.send("cancelChat", "other", Map.of());

            assertThat(cancelled).isEmpty();
            assertThat(field(f, "activeChatOperationId")).isEqualTo("chat-1");
            assertThat((long) field(f, "activeChatId")).isEqualTo(7L);
        }

        @Test
        void validatorAcceptsCancelChatOnlyWithAnOperationId() {
            ObjectNode valid =
                    MAPPER.createObjectNode()
                            .put("protocolVersion", 1)
                            .put("type", "cancelChat")
                            .put("operationId", "chat-1");
            assertThat(BridgeMessageValidator.isValid(valid)).isTrue();
            ObjectNode missing = valid.deepCopy();
            missing.remove("operationId");
            assertThat(BridgeMessageValidator.isValid(missing)).isFalse();
            ObjectNode blank = valid.deepCopy().put("operationId", "");
            assertThat(BridgeMessageValidator.isValid(blank)).isFalse();
            ObjectNode tooLong = valid.deepCopy().put("operationId", "x".repeat(129));
            assertThat(BridgeMessageValidator.isValid(tooLong)).isFalse();
        }
    }

    @Nested
    class PendingReviewLoading {

        @Test
        void preservesServiceFailuresAsTypedFailures() {
            IOException failure = new IOException("network unavailable");

            WebviewPanel.PendingReviewLoad result =
                    WebviewPanel.loadPendingReview(
                            () -> {
                                throw failure;
                            });

            assertThat(result.status()).isEqualTo(WebviewPanel.PendingReviewLoadStatus.FAILED);
            assertThat(result.failure()).isSameAs(failure);
            assertThat(result.review()).isNull();

            var message =
                    MAPPER.valueToTree(
                            WebviewPanel.pendingReviewFailureMessage("acme/platform#42", result));
            assertThat(message.path("type").asText()).isEqualTo("reviewError");
            assertThat(message.path("prKey").asText()).isEqualTo("acme/platform#42");
            assertThat(message.has("prState")).isFalse();
            assertThat(message.toString()).doesNotContain("NO_DRAFT");
        }

        @Test
        void distinguishesARealMissingReviewFromFailure() {
            WebviewPanel.PendingReviewLoad result = WebviewPanel.loadPendingReview(() -> null);

            assertThat(result.status()).isEqualTo(WebviewPanel.PendingReviewLoadStatus.NONE);
            assertThat(result.failure()).isNull();
            assertThat(result.review()).isNull();
        }
    }

    @Nested
    class GenerationMetadata {
        @Test
        void localDiffRequiresBothLiveRevisionsToMatch() {
            String head = "a".repeat(40);
            String base = "b".repeat(40);
            String moved = "c".repeat(40);
            var source = new PrDiffService.LocalSource("worktree", base, head);
            assertThat(
                            WebviewReviewController.matchesLocalDiff(
                                    source, new IntellijGitHubService.PRRevisions(head, base)))
                    .isTrue();
            assertThat(
                            WebviewReviewController.matchesLocalDiff(
                                    source, new IntellijGitHubService.PRRevisions(moved, base)))
                    .isFalse();
            assertThat(
                            WebviewReviewController.matchesLocalDiff(
                                    source, new IntellijGitHubService.PRRevisions(head, moved)))
                    .isFalse();
            assertThat(WebviewReviewController.matchesLocalDiff(source, null)).isFalse();
        }

        @Test
        void capturesGenerationTimeProviderAndModel() {
            var metadata =
                    WebviewPanel.generationMetadata(
                            ReviewProvider.COPILOT, "claude-sonnet-4.6", true);

            assertThat(metadata.promptVersion()).endsWith("-supervisor-on");
            assertThat(metadata.provider()).isEqualTo("copilot");
            assertThat(metadata.model()).isEqualTo("claude-sonnet-4.6");
        }
    }

    @Nested
    class IsWebviewPage {

        private static final String SERVED = "http://127.0.0.1:55767/";

        @Test
        void acceptsTheServedPageAndItsSubpaths() {
            assertThat(WebviewPanel.isWebviewPage(SERVED, SERVED)).isTrue();
            assertThat(WebviewPanel.isWebviewPage(SERVED + "index.html#pr", SERVED)).isTrue();
        }

        @Test
        void rejectsThePlaceholderAndOtherOrigins() {
            assertThat(
                            WebviewPanel.isWebviewPage(
                                    "file:///jbcefbrowser/123#url=about:blank", SERVED))
                    .isFalse();
            assertThat(WebviewPanel.isWebviewPage("http://127.0.0.1:1/", SERVED)).isFalse();
            assertThat(WebviewPanel.isWebviewPage(null, SERVED)).isFalse();
        }

        @Test
        void rejectsEveryPageBeforeTheServerStarts() {
            assertThat(WebviewPanel.isWebviewPage(SERVED, null)).isFalse();
        }
    }

    @Nested
    class BrowserHostLayout {

        @Test
        void browserTracksSuccessiveToolWindowSizes() {
            JPanel parent = new JPanel(new BorderLayout());
            JPanel browser = new JPanel();
            JPanel host = WebviewPanel.createBrowserHostPanel(browser);
            parent.add(host, BorderLayout.CENTER);

            layoutAt(parent, host, 640, 160);
            assertThat(host.getBounds()).isEqualTo(new Rectangle(0, 0, 640, 160));
            assertThat(browser.getBounds()).isEqualTo(new Rectangle(0, 0, 640, 160));

            layoutAt(parent, host, 640, 800);
            assertThat(host.getBounds()).isEqualTo(new Rectangle(0, 0, 640, 800));
            assertThat(browser.getBounds()).isEqualTo(new Rectangle(0, 0, 640, 800));
        }

        private static void layoutAt(JPanel parent, JPanel host, int width, int height) {
            parent.setSize(width, height);
            parent.doLayout();
            host.doLayout();
        }
    }

    @Nested
    class OpenFileResolution {

        @Test
        void prefersWorkspaceCheckoutAndFallsBackToReadOnlyPrWorktreeWithConfinement()
                throws Exception {
            Path root = Files.createTempDirectory("pr-pilot-openfile-");
            try {
                Path workspace = Files.createDirectories(root.resolve("workspace"));
                Path worktree = Files.createDirectories(root.resolve("worktree"));
                Path outside = Files.createDirectories(root.resolve("outside"));
                Files.createDirectories(workspace.resolve("src"));
                Files.createDirectories(worktree.resolve("src"));

                Path wsFile = Files.writeString(workspace.resolve("src/Main.java"), "v1\n");
                Path dotDotEnv = Files.writeString(workspace.resolve("..env"), "KEY=1\n");
                Files.writeString(worktree.resolve("src/Main.java"), "v2\n");
                Path wtAdded = Files.writeString(worktree.resolve("src/Added.java"), "new\n");
                Path secret = Files.writeString(outside.resolve("secret.txt"), "secret\n");

                AtomicInteger worktreeLookups = new AtomicInteger();
                var fromWorkspace =
                        WebviewPanelSupport.resolveOpenFileTarget(
                                workspace,
                                () -> {
                                    worktreeLookups.incrementAndGet();
                                    return worktree;
                                },
                                "src/Main.java",
                                15);
                assertThat(fromWorkspace).isNotNull();
                assertThat(fromWorkspace.file()).isEqualTo(wsFile.toRealPath());
                assertThat(fromWorkspace.zeroBasedLine()).isEqualTo(14);
                assertThat(fromWorkspace.temporaryWorktree()).isFalse();
                assertThat(worktreeLookups).hasValue(0);

                var fromDotDotPrefix =
                        WebviewPanelSupport.resolveOpenFileTarget(
                                workspace, () -> worktree, "..env", 10_000_001);
                assertThat(fromDotDotPrefix).isNotNull();
                assertThat(fromDotDotPrefix.file()).isEqualTo(dotDotEnv.toRealPath());
                assertThat(fromDotDotPrefix.zeroBasedLine()).isZero();

                assertThat(
                                WebviewPanelSupport.resolveOpenFileTarget(
                                                workspace, () -> worktree, "src/Main.java", -5)
                                        .zeroBasedLine())
                        .isZero();

                var fromWorktree =
                        WebviewPanelSupport.resolveOpenFileTarget(
                                workspace,
                                () -> {
                                    worktreeLookups.incrementAndGet();
                                    return worktree;
                                },
                                "src/Added.java",
                                1);
                assertThat(fromWorktree).isNotNull();
                assertThat(fromWorktree.file()).isEqualTo(wtAdded.toRealPath());
                assertThat(fromWorktree.zeroBasedLine()).isZero();
                assertThat(fromWorktree.temporaryWorktree()).isTrue();
                assertThat(worktreeLookups).hasValue(1);

                assertThat(
                                WebviewPanelSupport.resolveOpenFileTarget(
                                        workspace, () -> worktree, "../outside/secret.txt", 1))
                        .isNull();
                assertThat(
                                WebviewPanelSupport.resolveOpenFileTarget(
                                        workspace, () -> worktree, "src/bad\0name.java", 1))
                        .isNull();
                assertThat(
                                WebviewPanelSupport.resolveOpenFileTarget(
                                        workspace, () -> worktree, "src/bad:name?.java", 1))
                        .isNull();

                try {
                    Path link = workspace.resolve("src/Escape.java");
                    Files.createSymbolicLink(link, secret);
                    assertThat(
                                    WebviewPanelSupport.resolveOpenFileTarget(
                                            workspace, () -> null, "src/Escape.java", 1))
                            .isNull();
                } catch (UnsupportedOperationException | FileSystemException symlinkDenied) {
                    // Unprivileged Windows environments without Developer Mode cannot create OS
                    // symlinks.
                }
            } finally {
                PathUtils.deleteDirectory(root);
            }
        }

        @Test
        void resolveDirectorySkipsStaleEpochWithoutCreatingOrLeakingWorktrees() throws Exception {
            Path root = Files.createTempDirectory("pr-pilot-worktree-epoch-");
            try {
                AtomicInteger createdWorktrees = new AtomicInteger();
                GitWorktreeService trackingGit =
                        new GitWorktreeService() {
                            @Override
                            public File findGitRoot(File startDir) {
                                return root.toFile();
                            }

                            @Override
                            public void createWorktree(
                                    File repoDir, String branch, String headSha, File worktreeDir) {
                                createdWorktrees.incrementAndGet();
                            }
                        };
                WorktreeCoordinator<WebviewBridgeMessages.PrWorktree> coordinator =
                        new WorktreeCoordinator<>();
                WebviewWorktreeManager manager =
                        new WebviewWorktreeManager(
                                root.toString(),
                                new IntellijGitHubService(),
                                trackingGit,
                                coordinator);
                long staleEpoch = manager.epoch();
                assertThat(coordinator.acquireIfEpoch("acme/widget#9", staleEpoch)).isNotNull();
                manager.clear();
                assertThat(coordinator.acquireIfEpoch("acme/widget#9", staleEpoch)).isNull();

                PullRequest pr =
                        new PullRequest(
                                "PR",
                                "https://github.com/acme/widget/pull/9",
                                "acme",
                                "widget",
                                9,
                                "",
                                "author",
                                "2026-01-01");
                assertThat(manager.resolveDirectory(pr, staleEpoch)).isNull();
                assertThat(createdWorktrees).hasValue(0);
                assertThat(manager.activeValue()).isNull();
            } finally {
                PathUtils.deleteDirectory(root);
            }
        }
    }
}
