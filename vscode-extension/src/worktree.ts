import * as fs from 'fs';
import * as path from 'path';
import type { ActivePR, ViewState } from './extensionTypes';
import type { SidecarClient } from './sidecar';

export interface WorktreeDependencies {
    client: () => SidecarClient;
    workingDir: () => string;
    workspaceDirs?: () => string[];
    githubBaseUrl: () => string;
    push: (state: ViewState, message: object) => void;
}

const SAFE_REPO_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Lists deduplicated local candidate directories for a PR repo: primary, other workspace folders, and sibling `<parent>/<repo>`. */
export function candidateRepoDirs(primaryDir: string, workspaceDirs: string[], repo: string): string[] {
    const seen = new Set<string>();
    const candidates: string[] = [];
    const add = (raw: string | undefined): void => {
        if (!raw?.trim()) return;
        const normalized = path.resolve(raw);
        if (!seen.has(normalized)) {
            seen.add(normalized);
            candidates.push(raw);
        }
    };
    add(primaryDir);
    for (const dir of workspaceDirs) {
        add(dir);
    }
    if (
        primaryDir?.trim()
        && repo
        && repo !== '.'
        && repo !== '..'
        && SAFE_REPO_SEGMENT.test(repo)
    ) {
        const parent = path.dirname(path.resolve(primaryDir));
        const sibling = path.resolve(parent, repo);
        if (path.dirname(sibling) === parent) {
            try {
                if (fs.statSync(sibling).isDirectory()) {
                    add(sibling);
                }
            } catch {
                // Sibling directory does not exist or is unreadable.
            }
        }
    }
    return candidates;
}

function worktreeKey(pr: ActivePR): string {
    return `${pr.owner.toLowerCase()}/${pr.repo.toLowerCase()}#${pr.number}`;
}

function isSameActivePR(state: ViewState, pr: ActivePR): boolean {
    const active = state.activePR;
    return !!active
        && active.number === pr.number
        && active.owner.toLowerCase() === pr.owner.toLowerCase()
        && active.repo.toLowerCase() === pr.repo.toLowerCase();
}

/** Creates the cached worktree operations used by the review and chat handlers. */
export function createWorktreeOperations(deps: WorktreeDependencies): {
    clearWorktree: (state: ViewState) => void;
    resolveWorkingDir: (
        state: ViewState,
        pr: ActivePR,
        emitStatus: boolean,
        bridgePrKey?: string,
    ) => Promise<string>;
} {
    /** Removes the active PR worktree (if any) and clears the cached fields. Non-blocking cleanup. */
    const clearWorktree = (state: ViewState): void => {
        const wt = state.worktreeDir;
        const root = state.gitRoot;
        state.worktreeDir = null;
        state.worktreeHead = undefined;
        state.gitRoot = null;
        state.worktreeKey = null;
        state.worktreeEpoch++;
        state.worktreeCreation = null;
        if (wt && root) {
            void deps.client().removeWorktree(root, wt);
        }
    };

    /**
     * Resolves the working directory for a review/chat against `pr`. Asks the engine for a detached
     * git worktree pinned to the PR's head commit so the CLI reads exactly the code under review —
     * not the branch tip, which can move mid-review — then caches it for reuse. The operation fails
     * closed when a worktree cannot be created, preventing an AI provider from reading an unrelated
     * open checkout.
     */
    const resolveWorkingDir = async (
        state: ViewState,
        pr: ActivePR,
        emitStatus: boolean,
        bridgePrKey?: string,
    ): Promise<string> => {
        const fallback = deps.workingDir();
        const extraDirs = deps.workspaceDirs?.() ?? [];
        const key = worktreeKey(pr);
        if (state.worktreeDir && state.worktreeKey === key) return state.worktreeDir;
        const targetRepo = `${pr.owner}/${pr.repo}`;
        if (!fallback && extraDirs.length === 0) {
            throw new Error(`This pull request is in ${targetRepo}. Open ${targetRepo} and try again.`);
        }

        if (state.worktreeCreation?.key === key) return state.worktreeCreation.promise;
        const epoch = state.worktreeEpoch;
        const promise = createWorkingDir(state, pr, fallback, extraDirs, key, epoch, emitStatus, bridgePrKey);
        state.worktreeCreation = { key, promise };
        try {
            return await promise;
        } finally {
            if (state.worktreeCreation?.promise === promise) state.worktreeCreation = null;
        }
    };

    async function createWorkingDir(
        state: ViewState,
        pr: ActivePR,
        fallback: string,
        extraDirs: string[],
        key: string,
        epoch: number,
        emitStatus: boolean,
        bridgePrKey?: string,
    ): Promise<string> {
        const client = deps.client();
        const targetRepo = `${pr.owner}/${pr.repo}`;
        let gitRoot = '';
        for (const candidate of candidateRepoDirs(fallback, extraDirs, pr.repo)) {
            const candidateRoot = await client.findGitRoot(candidate);
            if (!candidateRoot) continue;
            const detected = await client.detectRepo(candidate);
            if (detected !== null && detected.toLowerCase() === targetRepo.toLowerCase()) {
                gitRoot = candidateRoot;
                break;
            }
        }
        if (!gitRoot) {
            const currentRepo = fallback ? await client.detectRepo(fallback) : null;
            if (currentRepo) {
                throw new Error(
                    `This pull request is in ${targetRepo}, which is not open (current repository: ${currentRepo}). Open ${targetRepo} and try again.`,
                );
            }
            throw new Error(`This pull request is in ${targetRepo}. Open ${targetRepo} and try again.`);
        }

        if (emitStatus) {
            deps.push(state, { type: 'reviewGenerating', prKey: bridgePrKey, message: 'Preparing PR branch…' });
        }

        try {
            const detailResult = await client.getPullRequestDetail(
                deps.githubBaseUrl(), pr.owner, pr.repo, pr.number);
            if (detailResult.status !== 'ok' || !detailResult.detail) throw new Error(detailResult.message);
            const head = detailResult.detail.head;
            if (!head?.ref.trim()) throw new Error('Unable to determine the pull request branch.');
            const isFork = !!head.repoFullName && head.repoFullName !== detailResult.detail.baseRepoFullName;

            const created = await client.createWorktree(
                gitRoot,
                pr.number,
                head.ref,
                head.sha ?? '',
                isFork ? head.cloneUrl ?? '' : '',
            );
            if (created.status !== 'created') {
                throw new Error(created.message || 'Unable to create an isolated pull request worktree.');
            }

            if (state.disposed || state.worktreeEpoch !== epoch || !isSameActivePR(state, pr)) {
                void client.removeWorktree(gitRoot, created.worktreeDir);
                throw new Error('The selected pull request changed while its worktree was being prepared.');
            }

            state.worktreeDir = created.worktreeDir;
            state.worktreeHead = head.sha ?? undefined;
            state.gitRoot = gitRoot;
            state.worktreeKey = key;
            return created.worktreeDir;
        } catch (err) {
            console.warn(`[pr-pilot] Worktree creation for PR #${pr.number} failed:`,
                err instanceof Error ? err.message : String(err));
            throw err;
        }
    }

    return { clearWorktree, resolveWorkingDir };
}
