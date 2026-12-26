import { randomUUID } from 'crypto';
import { PendingDraftIndex } from './pendingDraftIndex';
import { composeCustomInstructions } from './repositoryInstructions';
import { normalizeProvider } from './settingsView';
import { GitHubOperationError, LocalPrDiffError, providerNotInstalledMessage, toUserFacingError } from './userFacingError';
import {
    canPersistDraft,
    invalidateChatAndCancel,
    staleGenerationReason,
} from './operationCorrelation';
import type { LineComment, ReviewResult } from './models';
import type { OutcomeComment } from './sidecar';
import type { HandlerDependencies, Provider, ViewState } from './extensionTypes';
import type { SidecarChatAttachment, SidecarChatContext, SidecarChatResult, SidecarPrDetailResult, SidecarPrDiffResult } from './sidecarTypes';
import type { PreparedDeepReview } from './deepReview';
import { diffRevisions, recoverOversizedDiff, rememberShownCommit, sameDiffRevisions } from './prDiffFallback';

export interface ReviewHandlerApi {
    handleGenerateReview: (
        state: ViewState,
        msg: Record<string, unknown>,
        deep?: { pending: import('./deepReview').PreparedDeepReview; server: string },
    ) => Promise<void>;
    handleSaveDraft: (state: ViewState, msg: Record<string, unknown>) => Promise<void>;
    handleSubmitReview: (state: ViewState, msg: Record<string, unknown>) => Promise<void>;
    handleDeleteDraft: (state: ViewState, msg: Record<string, unknown>) => Promise<void>;
    handleCancelChat: (state: ViewState, msg: Record<string, unknown>) => Promise<void>;
    handleAskClaude: (state: ViewState, msg: Record<string, unknown>) => Promise<void>;
}

export function createReviewHandlers(deps: HandlerDependencies): ReviewHandlerApi {
const fallbackPendingDraftIndex = new PendingDraftIndex();
const pendingDraftIndex = () => deps.pendingDraftIndex?.() ?? fallbackPendingDraftIndex;

async function handleGenerateReview(state: ViewState, msg: Record<string, unknown>,
    deep?: { pending: PreparedDeepReview; server: string }): Promise<void> {
    const number = msg.number as number;
    const owner = msg.owner as string;
    const repo = msg.repo as string;
    if (!number || !owner || !repo) return;
    const key = deps.prKeyFromParts(number, owner, repo);
    if (deps.prKey(state.activePR) !== key) {
        deps.push(state, { type: 'reviewError', prKey: key, message: 'The selected pull request changed. Try again.' });
        return;
    }
    const operationId = msg.operationId as string;
    const previousOperationId = state.activeProviderOperation?.operationId;
    const selectionRevision = state.selectionRevision;
    const generationRevision = ++state.generationRevision;
    const activePr = state.activePR;
    const settings = {
        ...deps.snapshotReviewGenerationSettings(),
        rememberedRepositoryInstructions: deps.rememberedRepositoryInstructions(owner, repo),
    };
    const priorReview = deps.formatPriorReview(state.activeReviewResult);
    const isCurrentGeneration = () =>
        !state.disposed
        && deps.prKey(state.activePR) === key
        && state.selectionRevision === selectionRevision
        && state.generationRevision === generationRevision;
    const logDiscarded = (what: string) => {
        const reason = staleGenerationReason(state, deps.prKey(state.activePR) ?? '',
            { prKey: key, selectionRevision, generationRevision });
        console.warn(`[pr-pilot] Discarded ${what} for ${key}: ${reason ?? 'unknown reason'}`);
    };
    const providerOperation = {
        kind: 'review' as const,
        revision: generationRevision,
        operationId,
    };
    state.activeProviderOperation = providerOperation;
    if (previousOperationId && previousOperationId !== operationId) {
        await deps.cancelActiveProvider(previousOperationId);
    }

    // Provider preflight via the shared review-engine probe: fail fast with actionable guidance
    // instead of a raw CLI spawn error when the configured provider's binary isn't installed.
    const isCopilot = settings.provider === 'copilot';
    const setup = await deps.client().probeProviderSetup(settings.provider, false);
    if (!isCurrentGeneration()) {
        if (state.activeProviderOperation === providerOperation) state.activeProviderOperation = null;
        return;
    }
    if (!setup.available) {
        deps.push(state, {
            type: 'reviewError',
            prKey: key,
            message: providerNotInstalledMessage(settings.provider),
        });
        if (state.activeProviderOperation === providerOperation) state.activeProviderOperation = null;
        return;
    }

    deps.push(state, { type: 'reviewGenerating', prKey: key, message: 'Fetching PR data…' });
    try {
        const base = settings.githubBaseUrl;

        const requestedDiff = typeof msg.diff === 'string' && msg.diff.trim() ? msg.diff : undefined;
        let diff = requestedDiff ?? state.activeDiff;
        const pr = activePr ?? { number, owner, repo, title: '', body: '' };
        let oversizedDiff: SidecarPrDiffResult | undefined;
        let localDetail: SidecarPrDetailResult | undefined;
        const cachedRevisions = state.localDiffRevisions;
        let reviewedRevisions = state.reviewedDiffRevisions ?? cachedRevisions;
        if (requestedDiff && requestedDiff !== state.activeDiff && requestedDiff !== state.activeValidationDiff) {
            reviewedRevisions = null;
        }
        if (cachedRevisions && diff && !deep) {
            localDetail = await deps.client().getPullRequestDetail(base, owner, repo, number)
                .catch(() => undefined);
            if (!isCurrentGeneration()) return;
            const fresh = localDetail && diffRevisions(localDetail);
            if (fresh?.headSha !== cachedRevisions.headSha || fresh?.baseSha !== cachedRevisions.baseSha) {
                throw new LocalPrDiffError('Could not confirm the local diff still matches this pull request. Reopen the pull request and try again.');
            }
        }
        if (!diff) {
            const before = !deep
                ? await deps.client().getPullRequestDetail(base, owner, repo, number).catch(() => undefined)
                : undefined;
            const remote = await deps.client().getPullRequestDiff(base, owner, repo, number, 'review');
            if (!isCurrentGeneration()) return;
            if (remote?.status === 'diff_too_large' && !deep) {
                oversizedDiff = remote;
                localDetail = await deps.client().getPullRequestDetail(base, owner, repo, number);
            }
            const result = remote && !deep
                ? await recoverOversizedDiff(remote, deps, state, pr, base, 'review', isCurrentGeneration, localDetail)
                : remote;
            if (!result || result.status !== 'ok' || result.diff === null) {
                throw new GitHubOperationError(
                    result?.status ?? 'invalid_response',
                    result?.message ?? 'Invalid sidecar diff response.',
                );
            }
            diff = result.diff;
            if (!isCurrentGeneration()) return;
            state.activeDiff = diff;
            state.localDiffRevisions = localDetail ? diffRevisions(localDetail) : null;
            const after = !deep && !localDetail
                ? await deps.client().getPullRequestDetail(base, owner, repo, number).catch(() => undefined)
                : undefined;
            if (!isCurrentGeneration()) return;
            const afterRevisions = after ? diffRevisions(after) : null;
            reviewedRevisions = state.localDiffRevisions ?? (
                sameDiffRevisions(before && diffRevisions(before), afterRevisions) ? afterRevisions : null);
            state.reviewedDiffRevisions = reviewedRevisions ?? null;
        }
        // The incremental diff only feeds the model: activeDiff and every diff published to the
        // webview stay PR diffs so anchoring, validation and publishing are unchanged.
        let modelDiff = diff;
        let incrementalBaselineSha: string | undefined;
        let reviewScope: { kind: 'incremental'; baselineSha: string } | { kind: 'full'; fallbackReason: string } | undefined;
        if (msg.incremental === true && !deep) {
            const incremental = await deps.client().getIncrementalDiff(base, owner, repo, number);
            if (!incremental || incremental.status !== 'ok') {
                throw new GitHubOperationError(
                    incremental?.status ?? 'invalid_response',
                    incremental?.message ?? 'Invalid sidecar incremental diff response.',
                );
            }
            if (!isCurrentGeneration()) return;
            if (incremental.scope === 'incremental') {
                if (incremental.headSha !== reviewedRevisions?.headSha) reviewedRevisions = null;
                modelDiff = incremental.diff;
                incrementalBaselineSha = incremental.baselineSha;
                reviewScope = { kind: 'incremental', baselineSha: incremental.baselineSha };
            } else {
                reviewScope = { kind: 'full', fallbackReason: incremental.fallbackReason };
            }
        }
        let resolvedValidationDiff = oversizedDiff ? '' : state.activeValidationDiff;
        let reviewResultPublished = false;
        const validationDiffPromise = resolvedValidationDiff
            ? Promise.resolve(resolvedValidationDiff)
            : oversizedDiff && !deep
                ? recoverOversizedDiff(oversizedDiff, deps, state, pr, base, 'validation', isCurrentGeneration, localDetail)
                    .then((result) => result.diff ?? diff)
                    .catch(() => diff)
                : cachedRevisions && !deep
                    ? Promise.resolve(diff)
                    : (async () => {
                        const client = deps.client();
                        const beforeValidation = reviewedRevisions && await client.getPullRequestDetail(base, owner, repo, number);
                        const result = await client.getPullRequestDiff(base, owner, repo, number, 'validation');
                        if (result?.status !== 'ok' || result.diff === null || result.diff === diff) return diff;
                        if (reviewedRevisions) {
                            const after = await client.getPullRequestDetail(base, owner, repo, number);
                            if (!sameDiffRevisions(beforeValidation ? diffRevisions(beforeValidation) : null, reviewedRevisions)
                                || !sameDiffRevisions(diffRevisions(after), reviewedRevisions)) {
                                reviewedRevisions = null;
                                if (isCurrentGeneration()) {
                                    state.reviewedDiffRevisions = null;
                                    rememberShownCommit(state, key, undefined);
                                    if (reviewResultPublished) state.reviewedFile = undefined;
                                }
                            }
                        }
                        return result.diff;
                    })().catch(() => diff);
        void validationDiffPromise.then((fullDiff) => {
            if (!isCurrentGeneration()) return;
            resolvedValidationDiff = fullDiff;
            state.activeValidationDiff = fullDiff;
            if (reviewResultPublished) {
                deps.push(state, { type: 'validationDiffUpdated', prKey: key, validationDiff: fullDiff,
                    reviewedFileToken: state.reviewedFile?.token });
            }
        });

        const title = activePr?.title ?? '';
        const body = activePr?.body ?? '';

        // Resolve worktree, PR revisions, and existing reviews concurrently rather than serially.
        const [reviewDir, revisions, existingReviews] = await Promise.all([
            deep?.pending.preparation.worktree
                ? Promise.resolve(deep.pending.preparation.worktree)
                : deps.resolveWorkingDir(state, { number, owner, repo, title, body }, true, key),
            (localDetail ? Promise.resolve(localDetail) : deps.client().getPullRequestDetail(base, owner, repo, number))
                .then((d) => (d.status === 'ok'
                    ? { headSha: d.detail?.head?.sha ?? '', baseSha: d.detail?.baseSha ?? '' }
                    : { headSha: '', baseSha: '' }))
                .catch(() => ({ headSha: '', baseSha: '' })),
            state.prefetchedPrContext?.key === key
                ? state.prefetchedPrContext.existingReviewsPromise
                : deps.client().getExistingReviews(base, owner, repo, number)
                    .then((r) => (r?.status === 'ok' ? r.summary : ''))
                    .catch(() => ''),
        ]);
        if (!isCurrentGeneration()) return;

        // Phase 1 prompt context. CI checks are always fetched fresh for the current headSha so
        // checks finishing after selectPR are never missed; immutable commits and linked issues
        // reuse the selectPR prefetch when headSha still matches.
        const headSha = revisions.headSha;
        const prefetched = headSha
            && state.prefetchedPrContext?.key === key
            && state.prefetchedPrContext.headSha === headSha
            ? state.prefetchedPrContext
            : null;
        const commitsPromise = prefetched?.commitsPromise ?? deps.client().getCommits(base, owner, repo, number);
        const [checkStatus, commits, linkedIssue, repoProfile] = await Promise.all([
            headSha
                ? deps.client().getCheckStatus(base, owner, repo, headSha)
                : Promise.resolve({ summary: '', annotations: [] }),
            commitsPromise,
            prefetched?.linkedIssuesPromise ?? commitsPromise.then((commitContext) =>
                deps.client().getLinkedIssues(
                    base,
                    owner,
                    repo,
                    body,
                    commitContext.closingIssueNumbers,
                )),
            deps.client().getRepoProfile(reviewDir),
        ]);
        if (!isCurrentGeneration()) return;

        // Per-review overrides from the webview take precedence over the saved settings defaults.
        const guidance = settings.guidance;
        const focusAreas = typeof msg.focusAreas === 'string' && msg.focusAreas.trim()
            ? msg.focusAreas.trim()
            : guidance.focusAreas;
        const customInstructions = composeCustomInstructions(
            `${owner}/${repo}`,
            settings.rememberedRepositoryInstructions,
            typeof msg.customInstructions === 'string' && msg.customInstructions.trim()
                ? msg.customInstructions.trim()
                : guidance.customInstructions,
        );

        // Prompt construction happens sidecar-side (shared review-engine ReviewPrompts via ClaudeService/CopilotService);
        // the extension only supplies raw PR/diff/context fields.
        let result: ReviewResult | null;
        try {
            // The server reads the reviewer's checkout (gitRoot), never the PR worktree, because the
            // IDE's language servers index only the open workspace. Deep reviews bring their own
            // IntelliJ evidence and keep MCP disabled engine-side.
            result = await deps.withCodeIntelligence(
                settings.vscodeCodeIntelligence && !deep,
                state.gitRoot,
                (hostCodeIntelligence) => deps.client().generateReview(
                {
                operationId,
                deepReview: deep ? { retainedId: deep.pending.preparation.retainedId, server: deep.server } : undefined,
                provider: settings.provider,
                projectDir: reviewDir,
                model: settings.model,
                effort: settings.effort,
                inheritMcp: settings.inheritMcp,
                configDir: isCopilot ? settings.configDir : undefined,
                selfCritique: settings.selfCritique,
                reviewSupervisorEnabled: settings.supervisorEnabled,
                secondReviewerModel: settings.secondReviewerModel || undefined,
                secondReviewerEffort: isCopilot && settings.secondReviewerModel ? settings.secondReviewerEffort : undefined,
                baseSha: revisions.baseSha || undefined,
                incrementalBaselineSha,
                chunkedReview: msg.chunkedReview === true && !incrementalBaselineSha,
                pr: {
                    title,
                    // htmlUrl/author/createdAt/isDraft aren't used by ClaudeService/CopilotService's
                    // prompt building (see review-engine ReviewPrompts.buildPrompt) — ActivePR
                    // doesn't track them, so placeholders are supplied to satisfy the sidecar's
                    // PrParams shape without any loss of behavior.
                    htmlUrl: '',
                    owner,
                    repo,
                    number,
                    body,
                    author: '',
                    createdAt: '',
                    isDraft: false,
                },
                diff: modelDiff,
                priorReview,
                existingReviews,
                // Guidance in the PR worktree is authored by the change under review, so the host
                // never reads it; the engine resolves guidance and file history from baseSha.
                repoGuidelines: '',
                guidanceGlobs: guidance.guidanceGlobs,
                rulesDirectory: settings.rulesDirectory || undefined,
                builtInRules: settings.builtInRules,
                focusAreas,
                customInstructions,
                ciStatus: checkStatus.summary,
                commits: commits.summary,
                linkedIssue,
                repoProfile,
                ciAnnotations: checkStatus.annotations.map((a) => ({
                    file: a.path,
                    line: a.startLine,
                    level: a.level,
                    message: a.message,
                })),
                hostCodeIntelligence,
                },
                (status) => {
                    if (isCurrentGeneration()) deps.push(state, { type: 'reviewGenerating', prKey: key, message: status });
                },
                (kind, chunk) => {
                    if (isCurrentGeneration()) deps.push(state, { type: 'reviewChunk', prKey: key, kind, chunk });
                },
            ),
            );
        } finally {
            if (state.activeProviderOperation === providerOperation) state.activeProviderOperation = null;
        }

        if (!result) throw new Error('Provider produced no output.');
        if (deep) {
            const fresh = await deps.freshDeepPr(number, owner, repo);
            if (fresh.detail.head?.sha !== deep.pending.preparation.head || fresh.diff !== deep.pending.diff
                || deep.pending.settings !== JSON.stringify(deps.snapshotReviewGenerationSettings())) {
                throw new Error('Deep review identity changed before delivery. Output was not published.');
            }
        }
        if (!isCurrentGeneration()) {
            logDiscarded('generated review');
            return;
        }
        state.activeReviewResult = result;
        rememberShownCommit(state, key,
            deep ? deep.pending.preparation.head : state.reviewedDiffRevisions?.headSha);
        const reviewedHead = deep
            ? !resolvedValidationDiff || resolvedValidationDiff === deep.pending.diff ? deep.pending.preparation.head : undefined
            : reviewedRevisions?.headSha === state.worktreeHead ? state.worktreeHead : undefined;
        state.reviewedFile = reviewedHead && /^[0-9a-f]{40}$/.test(reviewedHead)
            ? { token: randomUUID(), commit: reviewedHead }
            : undefined;
        state.generatedReviews.set(key, {
            result,
            editedResult: null,
            attribution: {
                provider: settings.provider,
                model: settings.model,
                secondReviewerModel: deep ? '' : settings.secondReviewerModel,
                reviewSupervisorEnabled: settings.supervisorEnabled,
            },
        });
        deps.push(state, {
            type: 'reviewResult',
            prKey: key,
            result,
            diff,
            validationDiff: resolvedValidationDiff ?? diff,
            reviewedFileToken: state.reviewedFile?.token,
            ...(reviewScope ? { reviewScope } : {}),
        });
        reviewResultPublished = true;
    } catch (err) {
        if (isCancellationError(err)) return;
        if (!isCurrentGeneration()) {
            logDiscarded(`review error (${err instanceof Error ? err.message : String(err)})`);
            return;
        }
        if (deep) {
            state.deepReview.retry(deep.pending);
            deps.push(state, { type: 'deepReviewPrepared', operationId, prKey: key, ...deep.pending.preparation,
                message: deepReviewError(err) });
            return;
        }
        deps.push(state, { type: 'reviewError', prKey: key, message: toUserFacingError(err, 'generate review') });
    }
}

function deepReviewError(error: unknown): string {
    return (error instanceof Error ? error.message : 'IntelliJ-assisted review could not continue.').slice(0, 4096);
}

async function handleSaveDraft(state: ViewState, msg: Record<string, unknown>): Promise<void> {
    const number = msg.number as number;
    const owner = msg.owner as string;
    const repo = msg.repo as string;
    const saveId = msg.saveId as number;
    const resultFromMsg = msg.result as ReviewResult | undefined;
    const generatedResultFromMsg = msg.generatedResult as ReviewResult | undefined;
    const orphansFromMsg = (msg.orphans as LineComment[] | undefined) ?? [];
    const review = resultFromMsg ?? state.activeReviewResult;
    if (!number || !owner || !repo || !review) return;
    const key = deps.prKeyFromParts(number, owner, repo);
    const activeAtStart = deps.prKey(state.activePR) === key;
    if (!canPersistDraft(activeAtStart, resultFromMsg !== undefined)) {
        deps.push(state, { type: 'draftSaveError', prKey: key, saveId, message: 'The selected pull request changed before the draft could be saved.' });
        return;
    }
    const selectionRevision = state.selectionRevision;
    const shownCommit = state.shownCommits.get(key);

    try {
        await state.draftRecoveryStore.save(key, review, orphansFromMsg);
        const mutation = await deps.client().saveDraftReview(
            deps.githubBaseUrl(), owner, repo, number, review.summary, review.verdict,
            review.lineComments, orphansFromMsg, shownCommit,
        );
        if (mutation.status !== 'ok' || !mutation.reviewId) throw new Error(mutation.message);
        const { reviewId, commentsDropped } = mutation;
        await state.draftRecoveryStore.clear(key);
        await pendingDraftIndex().add(owner, repo, number);
        if (!state.disposed) {
            deps.push(state, { type: 'prDraftStatusUpdated', number, owner, repo, hasReviewDraft: true });
        }
        const tracked = state.generatedReviews.get(key);
        if (tracked) {
            state.generatedReviews.set(key, {
                ...tracked,
                result: generatedResultFromMsg ?? tracked.result,
                editedResult: review,
            });
        }
        if (deps.prKey(state.activePR) !== key || state.selectionRevision !== selectionRevision) return;
        state.activeReviewResult = review;
        state.pendingReviewId = reviewId;
        state.pendingReviewKey = key;
        deps.push(state, { type: 'draftSaved', prKey: key, saveId, reviewId, commentsDropped });
    } catch (err) {
        if (deps.prKey(state.activePR) !== key || state.selectionRevision !== selectionRevision) return;
        deps.push(state, {
            type: 'draftSaveError',
            prKey: key,
            saveId,
            message: toUserFacingError(err, 'save draft review'),
        });
    }
}

async function handleSubmitReview(state: ViewState, msg: Record<string, unknown>): Promise<void> {
    const number = msg.number as number;
    const owner = msg.owner as string;
    const repo = msg.repo as string;
    const verdict = msg.verdict as string;
    const comment = msg.comment as string ?? '';
    if (!number || !owner || !repo || !verdict) return;
    const key = deps.prKeyFromParts(number, owner, repo);
    // Always notify the webview when there is no usable draft to submit — the webview has
    // already flipped into a "submitting" spinner state before sending this message, so a
    // silent return here leaves the UI stuck forever with no way to recover.
    if (deps.prKey(state.activePR) !== key || state.pendingReviewKey !== key || !state.pendingReviewId) {
        deps.push(state, { type: 'reviewSubmitError', prKey: key, message: 'No pending draft review belongs to the selected pull request.' });
        return;
    }
    const reviewId = state.pendingReviewId;
    const selectionRevision = state.selectionRevision;

    try {
        const mutation = await deps.client().submitReview(
            deps.githubBaseUrl(), owner, repo, number, reviewId, verdict, comment);
        if (mutation.status !== 'ok') throw new Error(mutation.message);
        await state.draftRecoveryStore.clear(key);
        await pendingDraftIndex().remove(owner, repo, number);
        if (!state.disposed) {
            deps.push(state, { type: 'prDraftStatusUpdated', number, owner, repo, hasReviewDraft: false });
        }
        if (deps.prKey(state.activePR) !== key || state.selectionRevision !== selectionRevision) return;
        void recordReviewOutcome(state, key);
        if (state.pendingReviewId === reviewId && state.pendingReviewKey === key) {
            state.activeReviewResult = null;
            state.pendingReviewId = null;
            state.pendingReviewKey = null;
        }
        deps.push(state, { type: 'reviewSubmitted', prKey: key });
    } catch (err) {
        if (deps.prKey(state.activePR) !== key || state.selectionRevision !== selectionRevision) return;
        deps.push(state, {
            type: 'reviewSubmitError',
            prKey: key,
            message: toUserFacingError(err, 'submit draft review'),
        });
    }
}

/**
 * Logs what the reviewer did with each generated comment. Deliberately not awaited: the review has
 * already been submitted, so instrumentation must not delay the UI or be able to fail the submit.
 * A no-op when no generated review is held — a draft loaded from GitHub in a later session was
 * never generated locally, so there is nothing to compare it against.
 *
 * Mirrors WebviewPanel.recordReviewOutcome.
 */

async function recordReviewOutcome(state: ViewState, key: string): Promise<void> {
    const tracked = state.generatedReviews.get(key);
    if (!tracked) return;
    state.generatedReviews.delete(key);
    const generated = tracked.result;
    const submitted = tracked.editedResult ?? generated;
    const toOutcome = (comments: LineComment[] | undefined): OutcomeComment[] =>
        (comments ?? []).map((c) => ({
            file: c.file,
            line: c.line,
            type: c.type,
            body: c.body,
            severity: c.severity,
            category: c.category,
            confidence: c.confidence,
            corroborated: (c.sources?.length ?? 0) >= 2,
        }));
    await deps.client().recordReviewOutcome(
        tracked.attribution.provider,
        tracked.attribution.model,
        tracked.attribution.reviewSupervisorEnabled,
        toOutcome(generated.lineComments),
        toOutcome(submitted.lineComments),
        tracked.attribution.secondReviewerModel ?? '',
    );
}

async function handleDeleteDraft(state: ViewState, msg: Record<string, unknown>): Promise<void> {
    const number = msg.number as number;
    const owner = msg.owner as string;
    const repo = msg.repo as string;
    if (!number || !owner || !repo) return;
    const key = deps.prKeyFromParts(number, owner, repo);
    // Same reasoning as handleSubmitReview: the webview is already showing a "deleting"
    // spinner, so any early exit here must push an error or the UI hangs forever.
    if (deps.prKey(state.activePR) !== key || state.pendingReviewKey !== key || !state.pendingReviewId) {
        deps.push(state, { type: 'draftDeleteError', prKey: key, message: 'The pending draft does not belong to the selected pull request.' });
        return;
    }
    const reviewId = state.pendingReviewId;
    const selectionRevision = state.selectionRevision;

    try {
        const mutation = await deps.client().deleteDraftReview(
            deps.githubBaseUrl(), owner, repo, number, reviewId);
        if (mutation.status !== 'ok') throw new Error(mutation.message);
        await state.draftRecoveryStore.clear(key);
        state.generatedReviews.delete(key);
        await pendingDraftIndex().remove(owner, repo, number);
        if (!state.disposed) {
            deps.push(state, { type: 'prDraftStatusUpdated', number, owner, repo, hasReviewDraft: false });
        }
        if (deps.prKey(state.activePR) !== key || state.selectionRevision !== selectionRevision) return;
        if (state.pendingReviewId === reviewId && state.pendingReviewKey === key) {
            state.activeReviewResult = null;
            state.pendingReviewId = null;
            state.pendingReviewKey = null;
        }
        deps.push(state, { type: 'draftDeleted', prKey: key });
    } catch (err) {
        if (deps.prKey(state.activePR) !== key || state.selectionRevision !== selectionRevision) return;
        deps.push(state, {
            type: 'draftDeleteError',
            prKey: key,
            message: toUserFacingError(err, 'delete draft review'),
        });
    }
}

/**
 * Stops the chat answer the webview is waiting for without deleting conversation history. Only the
 * operation that owns the provider is cancelled; the revision bump drops its late output silently.
 */

async function handleCancelChat(state: ViewState, msg: Record<string, unknown>): Promise<void> {
    const ownsProvider = state.activeProviderOperation?.kind === 'chat'
        && state.activeProviderOperation.operationId === msg.operationId;
    if (!ownsProvider) return;
    await invalidateChatAndCancel(state, () => deps.cancelActiveProvider(msg.operationId as string));
}

async function handleAskClaude(state: ViewState, msg: Record<string, unknown>): Promise<void> {
    const question = msg.question as string ?? '';
    if (!question.trim()) return;

    const key = deps.prKey(state.activePR);
    const activePr = state.activePR;
    const selectionRevision = state.selectionRevision;
    const chatRevision = ++state.chatRevision;
    const history = key ? [...(state.chatHistory.get(key) ?? [])] : [];
    const independent = msg.independentVerification === true;
    const context = buildChatContext(state, chatAttachment(msg), independent);
    const c = deps.config();
    const selectedProvider: Provider = normalizeProvider(c.get<string>('reviewProvider', 'claude'));
    const model = selectedProvider === 'antigravity'
        ? c.get<string>('reviewModelAntigravity', '').trim()
        : undefined;
    const effort = c.get<string>('reviewEffort', 'high').trim() || 'high';
    const inheritMcp = selectedProvider === 'copilot'
        ? c.get<boolean>('copilotInheritMcp', false)
        : false;
    const configDir = selectedProvider === 'copilot'
        ? c.get<string>('copilotConfigDir', '').trim()
        : undefined;
    const isCurrentChat = () =>
        !state.disposed
        && state.chatRevision === chatRevision
        && state.selectionRevision === selectionRevision
        && deps.prKey(state.activePR) === key;
    const operationId = msg.operationId as string;
    const previousOperationId = state.activeProviderOperation?.operationId;
    const providerOperation = {
        kind: 'chat' as const,
        revision: chatRevision,
        operationId,
    };
    state.activeProviderOperation = providerOperation;

    try {
        if (previousOperationId && previousOperationId !== operationId) {
            await deps.cancelActiveProvider(previousOperationId);
        }
        // Reuse the PR-branch worktree if one was built for the active PR (e.g. during review) so
        // chat sees the same source.
        const chatDir = activePr
            ? await deps.resolveWorkingDir(state, activePr, false)
            : deps.workingDir();
        if (!isCurrentChat()) return;
        let result: SidecarChatResult;
        try {
            result = await deps.withCodeIntelligence(
                selectedProvider === 'copilot'
                    && c.get<boolean>('experimentalVsCodeCodeIntelligence', false) === true
                    && activePr !== null,
                state.gitRoot,
                (hostCodeIntelligence) => deps.client().chatReview(
                {
                operationId,
                provider: selectedProvider,
                projectDir: chatDir,
                ...(model ? { model } : {}),
                effort,
                inheritMcp,
                configDir,
                hostCodeIntelligence,
                context,
                history: independent ? [] : history,
                userMessage: question,
                },
                (chunk) => {
                    if (isCurrentChat()) deps.push(state, { type: 'chatChunk', prKey: key ?? undefined, chunk });
                },
            ),
            );
        } finally {
            if (state.activeProviderOperation === providerOperation) state.activeProviderOperation = null;
        }
        if (!isCurrentChat()) return;
        const response = result.content;
        if (key) {
            state.chatHistory.set(key, [
                ...history,
                { role: 'USER', content: result.historyQuestion || question },
                { role: 'ASSISTANT', content: response },
            ]);
        }
        deps.push(state, { type: 'chatResponse', prKey: key ?? undefined, response });
    } catch (err) {
        if (isCancellationError(err) || !isCurrentChat()) return;
        deps.push(state, { type: 'chatError', prKey: key ?? undefined, message: toUserFacingError(err, 'answer chat question') });
    }
}

// ── Utilities ──────────────────────────────────────────────────────────────────

function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

function isCancellationError(err: unknown): boolean {
    return errorMessage(err).toLowerCase().includes('cancel');
}
    return {
        handleGenerateReview,
        handleSaveDraft,
        handleSubmitReview,
        handleDeleteDraft,
        handleCancelChat,
        handleAskClaude,
    };
}

/** The pull request, diff, and generated review a chat question is asked about. */
export function buildChatContext(state: ViewState, attachment?: SidecarChatAttachment, independent = false): SidecarChatContext | undefined {
    const pr = state.activePR;
    if (!pr) return undefined;
    const review = independent ? undefined : state.activeReviewResult;
    return {
        owner: pr.owner,
        repo: pr.repo,
        number: pr.number,
        title: pr.title,
        author: pr.author,
        body: pr.body,
        diff: state.activeDiff || undefined,
        reviewVerdict: review?.verdict,
        reviewSummary: review?.summary,
        reviewComments: (review?.lineComments ?? []).map((c) => ({
            file: c.file,
            line: c.line,
            type: c.type,
            severity: c.severity,
            body: c.body,
        })),
        attachment,
    };
}

/** The attached text of an askClaude message and where it came from, or undefined when absent. */
export function chatAttachment(msg: Record<string, unknown>): SidecarChatAttachment | undefined {
    const text = typeof msg.context === 'string' ? msg.context : '';
    if (!text.trim()) return undefined;
    const location = msg.contextLocation;
    if (!location || typeof location !== 'object') return { text };
    const loc = location as Record<string, unknown>;
    const line = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined);
    return {
        text,
        file: typeof loc.file === 'string' && loc.file.trim() ? loc.file : undefined,
        startLine: line(loc.startLine),
        endLine: line(loc.endLine),
        oldSide: loc.oldSide === true,
    };
}
