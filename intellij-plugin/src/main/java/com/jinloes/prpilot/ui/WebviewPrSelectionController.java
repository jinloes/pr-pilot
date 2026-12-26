package com.jinloes.prpilot.ui;

import static com.intellij.openapi.application.ApplicationManager.getApplication;
import static com.jinloes.prpilot.ui.WebviewPrSupport.bridgePrKey;
import static com.jinloes.prpilot.ui.WebviewPrSupport.hydratePullRequest;

import com.jinloes.prpilot.model.PullRequest;
import com.jinloes.prpilot.model.ReviewResult;
import com.jinloes.prpilot.services.DraftRecoveryStore;
import com.jinloes.prpilot.services.IntellijGitHubService;
import com.jinloes.prpilot.services.PendingReviewIndex;
import com.jinloes.prpilot.services.PendingReviewIndexNotifications;
import com.jinloes.prpilot.services.UserFacingErrors;
import com.jinloes.prpilot.sidecar.pr.PrDetail;
import com.jinloes.prpilot.ui.WebviewBridgeMessages.DraftLoadedMsg;
import com.jinloes.prpilot.ui.WebviewBridgeMessages.DraftLoadingMsg;
import com.jinloes.prpilot.ui.WebviewBridgeMessages.ErrorMsg;
import com.jinloes.prpilot.ui.WebviewBridgeMessages.PrDraftStatusMsg;
import com.jinloes.prpilot.ui.WebviewBridgeMessages.ProviderReadinessDto;
import com.jinloes.prpilot.util.LogRedactor;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;
import org.apache.commons.lang3.StringUtils;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Loads a selected pull request and restores its draft state. */
final class WebviewPrSelectionController {
    private static final Logger log = LoggerFactory.getLogger(WebviewPrSelectionController.class);
    private final WebviewPanel panel;

    WebviewPrSelectionController(WebviewPanel panel) {
        this.panel = panel;
    }

    void handleSelectPR(int number, String owner, String repo) {
        String key = bridgePrKey(number, owner, repo);
        PullRequest pr =
                panel.cachedPRs.stream()
                        .filter(
                                p ->
                                        p.getNumber() == number
                                                && p.getOwner().equals(owner)
                                                && p.getRepo().equals(repo))
                        .findFirst()
                        .orElse(null);
        if (pr == null) {
            panel.pushMessage(
                    new DraftLoadedMsg(
                            "draftLoaded",
                            key,
                            "NO_DRAFT",
                            null,
                            null,
                            null,
                            null,
                            false,
                            false,
                            false,
                            "Pull request is no longer available. Refresh the pull request list and try again.",
                            panel.currentProviderReadiness(),
                            panel.intellijAssistedEnabled.getAsBoolean(),
                            panel.rememberedRepositoryInstructions(owner, repo)));
            return;
        }

        WebviewPanel.LifecycleTransition transition;
        synchronized (panel) {
            transition = panel.transitionToSelection(pr);
        }
        panel.finishLifecycleTransition(transition);
        long revision = transition.selectionRevision();
        long worktreeEpoch = panel.worktreeManager.epoch();

        getApplication()
                .invokeLater(
                        () -> {
                            if (panel.isCurrentSelection(key, revision)) {
                                panel.onPRSelected.accept(pr);
                            }
                        });
        panel.publishIfCurrentSelection(key, revision, new DraftLoadingMsg("draftLoading", key));

        getApplication()
                .executeOnPooledThread(
                        () -> {
                            // Check local index upfront (no network) so we can prefetch
                            // the current HEAD SHA in parallel if a staleness check is
                            // likely to be needed.
                            Optional<List<PendingReviewIndex.Entry>> localEntries =
                                    panel.loadHealthyDraftEntries();
                            if (localEntries.isEmpty()) {
                                panel.publishIfCurrentSelection(
                                        key,
                                        revision,
                                        new ErrorMsg(
                                                "reviewError",
                                                key,
                                                PendingReviewIndexNotifications.userMessage()));
                                return;
                            }
                            PendingReviewIndex.Entry localEntry =
                                    localEntries.orElseThrow().stream()
                                            .filter(
                                                    e ->
                                                            e.owner().equals(owner)
                                                                    && e.repo().equals(repo)
                                                                    && e.number() == number)
                                            .findFirst()
                                            .orElse(null);
                            String savedHeadSha = localEntry != null ? localEntry.headSha() : "";

                            // All calls are independent — run concurrently so total
                            // latency is max(each) instead of sum(each).
                            CompletableFuture<PrDetail> detailFuture =
                                    CompletableFuture.supplyAsync(
                                            () -> {
                                                try {
                                                    return panel.ghSvc.getPRDetail(
                                                            owner, repo, number);
                                                } catch (Exception e) {
                                                    log.warn(
                                                            "getPRDetail prefetch failed for {}",
                                                            key,
                                                            LogRedactor.sanitize(e));
                                                    return null;
                                                }
                                            });

                            CompletableFuture<WebviewPanel.PendingReviewLoad> pendingFuture =
                                    CompletableFuture.supplyAsync(
                                            () ->
                                                    WebviewPanel.loadPendingReview(
                                                            () ->
                                                                    panel.ghSvc.loadDraftReview(
                                                                            owner, repo, number)));

                            AtomicReference<Exception> diffFailure = new AtomicReference<>();
                            CompletableFuture<IntellijGitHubService.LoadedDiff> diffFuture =
                                    CompletableFuture.supplyAsync(
                                            () -> {
                                                try {
                                                    detailFuture.join();
                                                    return panel.ghSvc.loadPRDiff(
                                                            owner,
                                                            repo,
                                                            number,
                                                            false,
                                                            () ->
                                                                    panel.isCurrentSelection(
                                                                                    key, revision)
                                                                            ? panel.localDiffSource(
                                                                                    pr,
                                                                                    worktreeEpoch,
                                                                                    detailFuture
                                                                                            .join())
                                                                            : null);
                                                } catch (Exception e) {
                                                    log.warn(
                                                            "getPRDiff prefetch failed for {}",
                                                            key,
                                                            LogRedactor.sanitize(e));
                                                    diffFailure.set(e);
                                                    return null;
                                                }
                                            });

                            CompletableFuture<IntellijGitHubService.LoadedDiff>
                                    validationDiffFuture =
                                            CompletableFuture.supplyAsync(
                                                    () -> {
                                                        try {
                                                            detailFuture.join();
                                                            return panel.ghSvc.loadPRDiff(
                                                                    owner,
                                                                    repo,
                                                                    number,
                                                                    true,
                                                                    () ->
                                                                            panel
                                                                                            .isCurrentSelection(
                                                                                                    key,
                                                                                                    revision)
                                                                                    ? panel
                                                                                            .localDiffSource(
                                                                                                    pr,
                                                                                                    worktreeEpoch,
                                                                                                    detailFuture
                                                                                                            .join())
                                                                                    : null);
                                                        } catch (Exception e) {
                                                            log.warn(
                                                                    "getPRDiffFull prefetch failed"
                                                                            + " for {}",
                                                                    key,
                                                                    LogRedactor.sanitize(e));
                                                            return null;
                                                        }
                                                    });

                            CompletableFuture<String> reviewsFuture =
                                    CompletableFuture.supplyAsync(
                                            () -> {
                                                try {
                                                    return panel.ghSvc.getExistingReviewsSummary(
                                                            owner, repo, number);
                                                } catch (Exception e) {
                                                    log.warn(
                                                            "getExistingReviewsSummary prefetch"
                                                                    + " failed for {}",
                                                            key,
                                                            LogRedactor.sanitize(e));
                                                    return "";
                                                }
                                            });

                            PrDetail detail = detailFuture.join();
                            PullRequest hydratedPr = hydratePullRequest(pr, detail);
                            boolean merged = detail != null && detail.merged();
                            WebviewPanel.PendingReviewLoad pendingLoad = pendingFuture.join();
                            IntellijGitHubService.PendingReview pending = pendingLoad.review();
                            var loadedDiff = diffFuture.join();
                            var loadedValidation = validationDiffFuture.join();
                            String fetchedDiff = loadedDiff == null ? null : loadedDiff.diff();
                            String fetchedValidationDiff =
                                    loadedValidation == null ? null : loadedValidation.diff();
                            var localSource = loadedDiff == null ? null : loadedDiff.localSource();
                            var validationSource =
                                    loadedValidation == null
                                            ? null
                                            : loadedValidation.localSource();
                            if (localSource != null || validationSource != null) {
                                if (localSource == null || !localSource.equals(validationSource)) {
                                    fetchedValidationDiff = null;
                                }
                            }
                            String fetchedReviews = reviewsFuture.join();
                            String currentHeadSha =
                                    detail != null && detail.head() != null
                                            ? StringUtils.defaultString(detail.head().sha())
                                            : "";
                            String effectiveValidationDiff =
                                    StringUtils.isNotBlank(fetchedValidationDiff)
                                            ? fetchedValidationDiff
                                            : fetchedDiff;
                            IntellijGitHubService.PRRevisions reviewedRevisions = null;
                            if (localSource != null) {
                                reviewedRevisions =
                                        new IntellijGitHubService.PRRevisions(
                                                localSource.headSha(), localSource.baseSha());
                            } else if (StringUtils.isNotBlank(fetchedDiff)
                                    && detail != null
                                    && detail.head() != null
                                    && StringUtils.isNotBlank(detail.baseSha())
                                    && StringUtils.isNotBlank(detail.head().sha())) {
                                var before =
                                        new IntellijGitHubService.PRRevisions(
                                                detail.head().sha(), detail.baseSha());
                                if (before.equals(panel.reviewMetadata(owner, repo, number))) {
                                    reviewedRevisions = before;
                                }
                            }
                            ProviderReadinessDto providerReadiness =
                                    panel.currentProviderReadiness();

                            synchronized (panel) {
                                if (!panel.isCurrentSelectionLocked(key, revision)) {
                                    return;
                                }
                                panel.activePR = hydratedPr;
                                panel.prefetchedDiff = fetchedDiff;
                                panel.prefetchedLocalDiffSource = localSource;
                                panel.prefetchedReviewedRevisions = reviewedRevisions;
                                panel.rememberShownCommit(
                                        key,
                                        reviewedRevisions == null
                                                ? null
                                                : reviewedRevisions.headSha());
                                panel.prefetchedValidationDiff = effectiveValidationDiff;
                                panel.prefetchedExistingReviews = fetchedReviews;
                            }

                            if (pendingLoad.status()
                                    == WebviewPanel.PendingReviewLoadStatus.FAILED) {
                                log.warn(
                                        "loadDraftReview failed for {}",
                                        key,
                                        LogRedactor.sanitize(pendingLoad.failure()));
                                panel.publishIfCurrentSelection(
                                        key,
                                        revision,
                                        WebviewPanel.pendingReviewFailureMessage(key, pendingLoad));
                                return;
                            }

                            // Delete stale draft on a merged PR, best-effort.
                            if (merged
                                    && pending != null
                                    && panel.isCurrentSelection(key, revision)) {
                                try {
                                    panel.ghSvc.deleteDraftReview(
                                            owner, repo, number, pending.id());
                                } catch (Exception e) {
                                    log.warn(
                                            "deleteDraftReview failed for {}",
                                            key,
                                            LogRedactor.sanitize(e));
                                }
                                pending = null;
                            }

                            if (pending == null && localEntry != null) {
                                panel.reportPendingIndexMutation(
                                        "clearing a draft GitHub no longer has",
                                        panel.pendingIndex.remove(localEntry));
                            }

                            if (merged) {
                                panel.draftRecoveryStore.clear(key);
                                synchronized (panel) {
                                    if (!panel.isCurrentSelectionLocked(key, revision)) {
                                        return;
                                    }
                                    panel.pendingReviewId = null;
                                    panel.pendingReviewKey = null;
                                    panel.lastResult = null;
                                }
                                panel.publishIfCurrentSelection(
                                        key,
                                        revision,
                                        new PrDraftStatusMsg(
                                                "prDraftStatusUpdated",
                                                number,
                                                owner,
                                                repo,
                                                false));
                                panel.publishIfCurrentSelection(
                                        key,
                                        revision,
                                        new DraftLoadedMsg(
                                                "draftLoaded",
                                                key,
                                                "MERGED",
                                                null,
                                                null,
                                                fetchedDiff,
                                                effectiveValidationDiff,
                                                false,
                                                false,
                                                false,
                                                "PR is merged.",
                                                providerReadiness,
                                                panel.intellijAssistedEnabled.getAsBoolean(),
                                                panel.rememberedRepositoryInstructions(
                                                        owner, repo)));
                                return;
                            }

                            // Without a diff every comment would look unanchored, and the next save
                            // would move them all into the review text.
                            if (diffFailure.get() != null) {
                                panel.publishIfCurrentSelection(
                                        key,
                                        revision,
                                        new ErrorMsg(
                                                "reviewError",
                                                key,
                                                UserFacingErrors.forGitHub(
                                                        diffFailure.get(),
                                                        "load the pull request diff")));
                                return;
                            }

                            DraftRecoveryStore.Snapshot recovery =
                                    panel.draftRecoveryStore.get(key);
                            String currentBaseSha =
                                    detail != null
                                            ? StringUtils.defaultString(detail.baseSha())
                                            : "";
                            startBackgroundReviewWarmup(
                                    key,
                                    revision,
                                    number,
                                    owner,
                                    repo,
                                    hydratedPr,
                                    currentHeadSha,
                                    currentBaseSha);
                            if (pending != null || recovery != null) {
                                boolean stale =
                                        pending != null
                                                && StringUtils.isNotBlank(savedHeadSha)
                                                && !savedHeadSha.equals(currentHeadSha);
                                ReviewResult restored =
                                        recovery != null ? recovery.result() : pending.result();
                                String reviewId = pending != null ? pending.id() : null;
                                ReviewResultDto dto = ReviewMapper.INSTANCE.toDto(restored);
                                var reviewed =
                                        reviewedRevisions != null
                                                        && recovery == null
                                                        && pending != null
                                                        && reviewedRevisions
                                                                .headSha()
                                                                .equals(pending.commitId())
                                                ? WebviewPanel.ReviewedFile.forCommit(
                                                        pending.commitId())
                                                : null;
                                synchronized (panel) {
                                    if (!panel.isCurrentSelectionLocked(key, revision)) {
                                        return;
                                    }
                                    panel.pendingReviewId = reviewId;
                                    panel.pendingReviewKey =
                                            StringUtils.isNotBlank(reviewId) ? key : null;
                                    panel.lastResult = restored;
                                    panel.reviewedFile = reviewed;
                                }
                                panel.publishIfCurrentSelection(
                                        key,
                                        revision,
                                        new PrDraftStatusMsg(
                                                "prDraftStatusUpdated", number, owner, repo, true));
                                panel.publishIfCurrentSelection(
                                        key,
                                        revision,
                                        new DraftLoadedMsg(
                                                "draftLoaded",
                                                key,
                                                "DRAFT_PRESENT",
                                                reviewId,
                                                dto,
                                                fetchedDiff,
                                                effectiveValidationDiff,
                                                stale,
                                                pending != null && pending.importedFromGitHub(),
                                                recovery != null,
                                                recovery != null
                                                        ? "Recovered a local draft snapshot; save is pending."
                                                        : "Loaded pending draft review.",
                                                providerReadiness,
                                                panel.intellijAssistedEnabled.getAsBoolean(),
                                                panel.rememberedRepositoryInstructions(owner, repo),
                                                reviewed == null ? null : reviewed.token()));
                                return;
                            }

                            synchronized (panel) {
                                if (!panel.isCurrentSelectionLocked(key, revision)) {
                                    return;
                                }
                                panel.pendingReviewId = null;
                                panel.pendingReviewKey = null;
                                panel.lastResult = null;
                            }
                            panel.publishIfCurrentSelection(
                                    key,
                                    revision,
                                    new PrDraftStatusMsg(
                                            "prDraftStatusUpdated", number, owner, repo, false));
                            panel.publishIfCurrentSelection(
                                    key,
                                    revision,
                                    new DraftLoadedMsg(
                                            "draftLoaded",
                                            key,
                                            "NO_DRAFT",
                                            null,
                                            null,
                                            fetchedDiff,
                                            effectiveValidationDiff,
                                            false,
                                            false,
                                            false,
                                            "",
                                            providerReadiness,
                                            panel.intellijAssistedEnabled.getAsBoolean(),
                                            panel.rememberedRepositoryInstructions(owner, repo)));
                        });
    }

    private void startBackgroundReviewWarmup(
            String key,
            long revision,
            int number,
            String owner,
            String repo,
            PullRequest hydratedPr,
            String headSha,
            String baseSha) {
        if (StringUtils.isBlank(headSha)) return;
        getApplication()
                .executeOnPooledThread(
                        () -> {
                            if (!panel.isCurrentSelection(key, revision)) return;
                            IntellijGitHubService.CommitContext commits =
                                    new IntellijGitHubService.CommitContext("", List.of());
                            try {
                                commits = panel.ghSvc.getCommitContext(owner, repo, number);
                            } catch (Exception e) {
                                log.debug("Background commit prefetch failed: {}", e.getMessage());
                            }
                            if (!panel.isCurrentSelection(key, revision)) return;
                            String linkedIssue = "";
                            try {
                                linkedIssue =
                                        panel.ghSvc.getLinkedIssueSummary(
                                                owner,
                                                repo,
                                                hydratedPr.getBody(),
                                                commits.closingIssueNumbers());
                            } catch (Exception e) {
                                log.debug(
                                        "Background linked-issue prefetch failed: {}",
                                        e.getMessage());
                            }
                            synchronized (panel) {
                                if (panel.isCurrentSelectionLocked(key, revision)) {
                                    panel.prefetchedPrContext =
                                            new WebviewPanel.PrefetchedPrContext(
                                                    headSha,
                                                    baseSha,
                                                    commits.summary(),
                                                    linkedIssue);
                                }
                            }
                            if (panel.isCurrentSelection(key, revision)) {
                                try {
                                    panel.resolvePrClaudeService(hydratedPr);
                                } catch (Exception e) {
                                    log.debug(
                                            "Background worktree warmup skipped for PR #{}: {}",
                                            number,
                                            e.getMessage());
                                }
                            }
                        });
    }
}
