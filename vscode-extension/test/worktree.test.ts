import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { candidateRepoDirs, createWorktreeOperations } from '../src/worktree';
import type { ActivePR, ViewState } from '../src/extensionTypes';
import type { SidecarClient } from '../src/sidecar';

function makeState(activePR: ActivePR): ViewState {
    return {
        webview: {} as ViewState['webview'],
        prStateFilter: 'open',
        searchScope: 'currentRepo',
        activePR,
        activeDiff: '',
        localDiffRevisions: null,
        shownCommits: new Map(),
        activeValidationDiff: '',
        activeReviewsSummary: '',
        activePrContext: null,
        disposed: false,
        selectionRevision: 1,
        reviewGeneration: 0,
        activeReviewOperationId: null,
        chatGeneration: 0,
        activeChatOperationId: null,
        worktreeDir: null,
        gitRoot: null,
        worktreeKey: null,
        worktreeEpoch: 0,
        worktreeCreation: null,
        chatHistory: new Map(),
        mutationQueue: Promise.resolve(),
    } as unknown as ViewState;
}

describe('worktree repo resolution', () => {
    let tempDir: string;

    beforeEach(() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-pilot-worktree-test-'));
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('orders primary, extra workspace folders, and sibling directory without duplicates', () => {
        const primary = path.join(tempDir, 'alpha');
        const other = path.join(tempDir, 'beta');
        const sibling = path.join(tempDir, 'gamma');
        fs.mkdirSync(primary);
        fs.mkdirSync(other);
        fs.mkdirSync(sibling);

        assert.deepEqual(
            candidateRepoDirs(primary, [primary, other, '  '], 'gamma'),
            [primary, other, sibling],
        );
    });

    it('ignores unsafe traversal repo names for sibling lookup', () => {
        const primary = path.join(tempDir, 'alpha');
        fs.mkdirSync(primary);

        assert.deepEqual(candidateRepoDirs(primary, [], '../beta'), [primary]);
        assert.deepEqual(candidateRepoDirs(primary, [], '..'), [primary]);
        assert.deepEqual(candidateRepoDirs(primary, [], 'a/b'), [primary]);
    });

    it('resolves a PR worktree from another workspace folder or sibling checkout', async () => {
        const alpha = path.join(tempDir, 'alpha');
        const gamma = path.join(tempDir, 'gamma');
        fs.mkdirSync(alpha);
        fs.mkdirSync(gamma);
        const createdWorktree = path.join(tempDir, 'wt-7');

        const repoByDir = new Map<string, string>([
            [alpha, 'acme/alpha'],
            [gamma, 'acme/gamma'],
        ]);
        const client = {
            findGitRoot: async (dir: string) => (repoByDir.has(dir) ? dir : ''),
            detectRepo: async (dir: string) => repoByDir.get(dir) ?? null,
            getPullRequestDetail: async () => ({
                status: 'ok',
                detail: {
                    head: { ref: 'feat', sha: 'abc123', repoFullName: 'acme/gamma', cloneUrl: '' },
                    baseRepoFullName: 'acme/gamma',
                },
            }),
            createWorktree: async (gitRoot: string) => ({
                status: 'created',
                worktreeDir: gitRoot === gamma ? createdWorktree : '',
            }),
            removeWorktree: async () => {},
        } as unknown as SidecarClient;

        const pr: ActivePR = { number: 7, owner: 'acme', repo: 'gamma', title: 'Test', body: '' };
        const state = makeState(pr);
        const ops = createWorktreeOperations({
            client: () => client,
            workingDir: () => alpha,
            workspaceDirs: () => [alpha],
            githubBaseUrl: () => 'https://github.com',
            push: () => {},
        });

        const dir = await ops.resolveWorkingDir(state, pr, false);
        assert.equal(dir, createdWorktree);
        assert.equal(state.gitRoot, gamma);
    });

    it('surfaces an explicit error naming target and current repositories when no clone matches', async () => {
        const alpha = path.join(tempDir, 'alpha');
        fs.mkdirSync(alpha);
        const client = {
            findGitRoot: async (dir: string) => (dir === alpha ? alpha : ''),
            detectRepo: async (dir: string) => (dir === alpha ? 'acme/alpha' : null),
        } as unknown as SidecarClient;

        const pr: ActivePR = { number: 9, owner: 'acme', repo: 'missing', title: 'Test', body: '' };
        const state = makeState(pr);
        const ops = createWorktreeOperations({
            client: () => client,
            workingDir: () => alpha,
            workspaceDirs: () => [alpha],
            githubBaseUrl: () => 'https://github.com',
            push: () => {},
        });

        await assert.rejects(
            () => ops.resolveWorkingDir(state, pr, false),
            {
                message: 'This pull request is in acme/missing, which is not open (current repository: acme/alpha). Open acme/missing and try again.',
            },
        );
    });
});
