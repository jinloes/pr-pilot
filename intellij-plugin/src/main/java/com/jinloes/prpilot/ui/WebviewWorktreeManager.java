package com.jinloes.prpilot.ui;

import static com.intellij.openapi.application.ApplicationManager.getApplication;
import static com.jinloes.prpilot.ui.WebviewPrSupport.worktreeKey;

import com.jinloes.prpilot.model.PullRequest;
import com.jinloes.prpilot.review.GitWorktreeService;
import com.jinloes.prpilot.services.IntellijClaudeService;
import com.jinloes.prpilot.services.IntellijGitHubService;
import com.jinloes.prpilot.ui.WebviewBridgeMessages.PrWorktree;
import com.jinloes.prpilot.util.LogRedactor;
import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Owns isolated PR worktree acquisition, cleanup, and Claude service resolution. */
final class WebviewWorktreeManager {

    private static final Logger log = LoggerFactory.getLogger(WebviewWorktreeManager.class);
    private static final Pattern SAFE_REPO_SEGMENT = Pattern.compile("[A-Za-z0-9._-]+");

    /** Safe user-facing worktree resolution failure whose message may be displayed directly. */
    static final class WorktreeResolutionException extends IllegalStateException {
        WorktreeResolutionException(String message) {
            super(message);
        }
    }

    private final String projectPath;
    private final IntellijGitHubService ghSvc;
    private final GitWorktreeService worktreeService;
    private final WorktreeCoordinator<PrWorktree> worktrees;
    private final Supplier<List<String>> openProjectPaths;
    private final Function<String, String> repoDetector;

    WebviewWorktreeManager(
            String projectPath,
            IntellijGitHubService ghSvc,
            GitWorktreeService worktreeService,
            WorktreeCoordinator<PrWorktree> worktrees) {
        this(projectPath, ghSvc, worktreeService, worktrees, List::of);
    }

    WebviewWorktreeManager(
            String projectPath,
            IntellijGitHubService ghSvc,
            GitWorktreeService worktreeService,
            WorktreeCoordinator<PrWorktree> worktrees,
            Supplier<List<String>> openProjectPaths) {
        this(
                projectPath,
                ghSvc,
                worktreeService,
                worktrees,
                openProjectPaths,
                ghSvc == null ? ignored -> null : ghSvc::detectCurrentRepo);
    }

    WebviewWorktreeManager(
            String projectPath,
            IntellijGitHubService ghSvc,
            GitWorktreeService worktreeService,
            WorktreeCoordinator<PrWorktree> worktrees,
            Supplier<List<String>> openProjectPaths,
            Function<String, String> repoDetector) {
        this.projectPath = projectPath;
        this.ghSvc = ghSvc;
        this.worktreeService = worktreeService;
        this.worktrees = worktrees;
        this.openProjectPaths = openProjectPaths != null ? openProjectPaths : List::of;
        this.repoDetector = repoDetector != null ? repoDetector : ignored -> null;
    }

    IntellijClaudeService resolve(PullRequest pr) {
        return resolveForEpoch(pr, null);
    }

    private IntellijClaudeService resolveForEpoch(PullRequest pr, Long expectedEpoch) {
        WorktreeCoordinator.WorktreeLease<PrWorktree> lease;
        File detectedRoot;
        String key;
        synchronized (this) {
            if (pr == null) {
                throw new IllegalStateException("The selected pull request changed.");
            }
            key = worktreeKey(pr.getNumber(), pr.getOwner(), pr.getRepo());
            detectedRoot = findMatchingGitRoot(pr.getOwner(), pr.getRepo());
            if (detectedRoot == null) {
                String targetRepo = pr.getOwner() + "/" + pr.getRepo();
                String currentRepo = projectPath == null ? null : repoDetector.apply(projectPath);
                if (currentRepo != null && !currentRepo.isBlank()) {
                    throw new WorktreeResolutionException(
                            "This pull request is in "
                                    + targetRepo
                                    + ", which is not open (current repository: "
                                    + currentRepo
                                    + "). Open "
                                    + targetRepo
                                    + " and try again.");
                }
                throw new WorktreeResolutionException(
                        "This pull request is in "
                                + targetRepo
                                + ". Open "
                                + targetRepo
                                + " and try again.");
            }
            lease =
                    expectedEpoch == null
                            ? worktrees.acquire(key)
                            : worktrees.acquireIfEpoch(key, expectedEpoch);
            if (lease == null) {
                throw new IllegalStateException("The selected pull request changed.");
            }
        }

        if (!lease.owner()) {
            return serviceForWorktree(lease.future().join().directory());
        }

        File wt = worktreeService.newWorktreePath(pr.getNumber());
        try {
            IntellijGitHubService.PRHeadInfo headInfo =
                    ghSvc.getPRHeadInfo(pr.getOwner(), pr.getRepo(), pr.getNumber());
            if (headInfo.ref().isBlank()) {
                worktrees.fail(lease);
                throw new IllegalStateException("Unable to determine the pull request branch.");
            }

            if (headInfo.isFork()) {
                worktreeService.createWorktreeFromFork(
                        detectedRoot, headInfo.forkCloneUrl(), headInfo.ref(), headInfo.sha(), wt);
            } else {
                worktreeService.createWorktree(detectedRoot, headInfo.ref(), headInfo.sha(), wt);
            }

            PrWorktree created = new PrWorktree(wt, detectedRoot, headInfo.sha());
            if (worktrees.install(lease, created)) {
                log.info("Using worktree {} for PR #{}", wt, pr.getNumber());
                return serviceForWorktree(created.directory());
            }
            if (!worktreeService.removeWorktree(detectedRoot, wt)) {
                log.warn("Failed to remove discarded worktree at {}", wt);
            }
            throw new IllegalStateException("The selected pull request changed.");
        } catch (Exception e) {
            worktrees.fail(lease);
            if (wt.exists() && !worktreeService.removeWorktree(detectedRoot, wt)) {
                log.warn("Failed to remove incomplete worktree at {}", wt);
            }
            log.warn(
                    "Worktree creation for PR #{} failed", pr.getNumber(), LogRedactor.sanitize(e));
            throw new IllegalStateException(
                    "Unable to create an isolated pull request worktree.", e);
        }
    }

    PrWorktree clear() {
        return worktrees.clear();
    }

    PrWorktree activeValue() {
        return worktrees.activeValue();
    }

    PrWorktree activeValueForPr(PullRequest pr) {
        if (pr == null) return null;
        return worktrees.activeValueForKey(
                worktreeKey(pr.getNumber(), pr.getOwner(), pr.getRepo()));
    }

    long epoch() {
        return worktrees.epoch();
    }

    File resolveDirectory(PullRequest pr, long expectedEpoch) {
        if (worktrees.epoch() != expectedEpoch) {
            return null;
        }
        PrWorktree existing = activeValueForPr(pr);
        if (existing != null
                && existing.directory() != null
                && existing.directory().isDirectory()
                && worktrees.epoch() == expectedEpoch) {
            return existing.directory();
        }
        resolveForEpoch(pr, expectedEpoch);
        if (worktrees.epoch() != expectedEpoch) {
            return null;
        }
        PrWorktree resolved = activeValueForPr(pr);
        return resolved == null ? null : resolved.directory();
    }

    void removeAsync(PrWorktree worktree) {
        if (worktree != null && worktree.directory() != null && worktree.gitRoot() != null) {
            getApplication()
                    .executeOnPooledThread(
                            () -> {
                                try {
                                    if (!worktreeService.removeWorktree(
                                            worktree.gitRoot(), worktree.directory())) {
                                        log.warn(
                                                "Failed to remove worktree at {}",
                                                worktree.directory());
                                    }
                                } catch (Exception e) {
                                    log.warn(
                                            "Failed to remove worktree at {}",
                                            worktree.directory(),
                                            LogRedactor.sanitize(e));
                                }
                            });
        }
    }

    File findMatchingGitRoot(String owner, String repo) {
        if (owner == null || owner.isBlank() || repo == null || repo.isBlank()) {
            return null;
        }
        String targetRepo = owner + "/" + repo;
        List<String> openPaths = openProjectPaths.get();
        for (String candidate : candidateRepoPaths(projectPath, openPaths, repo)) {
            File root = worktreeService.findGitRoot(new File(candidate));
            if (root == null) {
                continue;
            }
            String detected = repoDetector.apply(candidate);
            if (detected != null && detected.equalsIgnoreCase(targetRepo)) {
                return root;
            }
        }
        return null;
    }

    static List<String> candidateRepoPaths(
            String primaryPath, List<String> openPaths, String repo) {
        Set<String> seen = new LinkedHashSet<>();
        List<String> candidates = new ArrayList<>();
        addCandidate(candidates, seen, primaryPath);
        if (openPaths != null) {
            for (String path : openPaths) {
                addCandidate(candidates, seen, path);
            }
        }
        String sibling = resolveSiblingDirectory(primaryPath, repo);
        if (sibling != null) {
            addCandidate(candidates, seen, sibling);
        }
        return candidates;
    }

    private static void addCandidate(List<String> candidates, Set<String> seen, String rawPath) {
        if (rawPath == null || rawPath.isBlank()) {
            return;
        }
        String normalized = Path.of(rawPath).toAbsolutePath().normalize().toString();
        if (seen.add(normalized)) {
            candidates.add(rawPath);
        }
    }

    private static String resolveSiblingDirectory(String primaryPath, String repo) {
        if (primaryPath == null
                || primaryPath.isBlank()
                || repo == null
                || repo.isBlank()
                || ".".equals(repo)
                || "..".equals(repo)
                || !SAFE_REPO_SEGMENT.matcher(repo).matches()) {
            return null;
        }
        Path parent = Path.of(primaryPath).toAbsolutePath().normalize().getParent();
        if (parent == null) {
            return null;
        }
        Path sibling = parent.resolve(repo).normalize();
        if (!parent.equals(sibling.getParent()) || !Files.isDirectory(sibling)) {
            return null;
        }
        return sibling.toString();
    }

    static IntellijClaudeService serviceForWorktree(File directory) {
        return new IntellijClaudeService(directory.getAbsolutePath());
    }
}
