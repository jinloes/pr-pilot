package com.jinloes.prpilot.ui;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.jinloes.prpilot.model.PullRequest;
import com.jinloes.prpilot.review.GitWorktreeService;
import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

class WebviewWorktreeManagerTest {

    private Path tempDir;

    @BeforeEach
    void setUp() throws Exception {
        tempDir = Files.createTempDirectory("pr-pilot-worktree-mgr-test");
    }

    @AfterEach
    void tearDown() throws Exception {
        if (tempDir != null && Files.exists(tempDir)) {
            try (var stream = Files.walk(tempDir)) {
                stream.sorted((a, b) -> b.compareTo(a))
                        .forEach(
                                p -> {
                                    try {
                                        Files.deleteIfExists(p);
                                    } catch (Exception ignored) {
                                    }
                                });
            }
        }
    }

    private static PullRequest pr(String owner, String repo, int number) {
        return new PullRequest(
                "Test PR",
                "https://github.com/" + owner + "/" + repo + "/pull/" + number,
                owner,
                repo,
                number,
                "",
                "octocat",
                "2026-07-29T00:00:00Z");
    }

    private static GitWorktreeService stubWorktreeService(Map<String, File> rootByPath) {
        return new GitWorktreeService() {
            @Override
            public File findGitRoot(File dir) {
                return rootByPath.get(dir.getPath());
            }
        };
    }

    @Nested
    class CandidateRepoPaths {

        @Test
        void ordersPrimaryThenOpenProjectsThenSiblingAndDeduplicates() throws Exception {
            Path primary = Files.createDirectory(tempDir.resolve("repo-a"));
            Path openOther = Files.createDirectory(tempDir.resolve("repo-b"));
            Path sibling = Files.createDirectory(tempDir.resolve("repo-c"));

            List<String> candidates =
                    WebviewWorktreeManager.candidateRepoPaths(
                            primary.toString(),
                            List.of(primary.toString(), openOther.toString(), "  "),
                            "repo-c");

            assertThat(candidates)
                    .containsExactly(primary.toString(), openOther.toString(), sibling.toString());
        }

        @Test
        void ignoresUnsafeOrTraversalRepoNamesForSiblingLookup() throws Exception {
            Path primary = Files.createDirectory(tempDir.resolve("repo-a"));

            assertThat(
                            WebviewWorktreeManager.candidateRepoPaths(
                                    primary.toString(), List.of(), "../other"))
                    .containsExactly(primary.toString());
            assertThat(
                            WebviewWorktreeManager.candidateRepoPaths(
                                    primary.toString(), List.of(), ".."))
                    .containsExactly(primary.toString());
            assertThat(
                            WebviewWorktreeManager.candidateRepoPaths(
                                    primary.toString(), List.of(), "a/b"))
                    .containsExactly(primary.toString());
        }
    }

    @Nested
    class FindMatchingGitRoot {

        @Test
        void matchesOpenProjectWhenCurrentWindowIsDifferentRepo() throws Exception {
            Path current = Files.createDirectory(tempDir.resolve("alpha"));
            Path otherOpen = Files.createDirectory(tempDir.resolve("beta"));
            Map<String, String> repos =
                    Map.of(current.toString(), "acme/alpha", otherOpen.toString(), "acme/beta");
            WebviewWorktreeManager manager =
                    new WebviewWorktreeManager(
                            current.toString(),
                            null,
                            stubWorktreeService(
                                    Map.of(
                                            current.toString(), current.toFile(),
                                            otherOpen.toString(), otherOpen.toFile())),
                            new WorktreeCoordinator<>(),
                            () -> List.of(current.toString(), otherOpen.toString()),
                            repos::get);

            assertThat(manager.findMatchingGitRoot("acme", "beta")).isEqualTo(otherOpen.toFile());
        }

        @Test
        void matchesSiblingDirectoryWhenNotOpenInAnotherWindow() throws Exception {
            Path current = Files.createDirectory(tempDir.resolve("alpha"));
            Path sibling = Files.createDirectory(tempDir.resolve("gamma"));
            Map<String, String> repos =
                    Map.of(current.toString(), "acme/alpha", sibling.toString(), "acme/gamma");
            WebviewWorktreeManager manager =
                    new WebviewWorktreeManager(
                            current.toString(),
                            null,
                            stubWorktreeService(
                                    Map.of(
                                            current.toString(), current.toFile(),
                                            sibling.toString(), sibling.toFile())),
                            new WorktreeCoordinator<>(),
                            List::of,
                            repos::get);

            assertThat(manager.findMatchingGitRoot("acme", "gamma")).isEqualTo(sibling.toFile());
        }

        @Test
        void skipsSiblingWithMismatchedRemoteOwner() throws Exception {
            Path current = Files.createDirectory(tempDir.resolve("alpha"));
            Path sibling = Files.createDirectory(tempDir.resolve("gamma"));
            Map<String, String> repos =
                    Map.of(current.toString(), "acme/alpha", sibling.toString(), "other-org/gamma");
            WebviewWorktreeManager manager =
                    new WebviewWorktreeManager(
                            current.toString(),
                            null,
                            stubWorktreeService(
                                    Map.of(
                                            current.toString(), current.toFile(),
                                            sibling.toString(), sibling.toFile())),
                            new WorktreeCoordinator<>(),
                            List::of,
                            repos::get);

            assertThat(manager.findMatchingGitRoot("acme", "gamma")).isNull();
        }
    }

    @Nested
    class Resolve {

        @Test
        void throwsActionableResolutionExceptionNamingCurrentAndTargetRepo() throws Exception {
            Path current = Files.createDirectory(tempDir.resolve("alpha"));
            Map<String, String> repos = Map.of(current.toString(), "acme/alpha");
            WebviewWorktreeManager manager =
                    new WebviewWorktreeManager(
                            current.toString(),
                            null,
                            stubWorktreeService(Map.of(current.toString(), current.toFile())),
                            new WorktreeCoordinator<>(),
                            List::of,
                            repos::get);

            assertThatThrownBy(() -> manager.resolve(pr("acme", "missing", 42)))
                    .isInstanceOf(WebviewWorktreeManager.WorktreeResolutionException.class)
                    .hasMessage(
                            "This pull request is in acme/missing, which is not open (current"
                                    + " repository: acme/alpha). Open acme/missing and try again.");
        }

        @Test
        void throwsActionableResolutionExceptionWhenNoRepoIsOpen() {
            WebviewWorktreeManager manager =
                    new WebviewWorktreeManager(
                            null,
                            null,
                            stubWorktreeService(Map.of()),
                            new WorktreeCoordinator<>(),
                            List::of,
                            ignored -> null);

            assertThatThrownBy(() -> manager.resolve(pr("acme", "missing", 42)))
                    .isInstanceOf(WebviewWorktreeManager.WorktreeResolutionException.class)
                    .hasMessage(
                            "This pull request is in acme/missing. Open acme/missing and try"
                                    + " again.");
        }
    }
}
