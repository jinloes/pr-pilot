/**
 * Pure view logic for the PR Pilot settings webview. This module intentionally imports nothing
 * from `vscode` so it can be unit-tested under node:test. The `vscode`-coupled controller lives in
 * settings.ts.
 *
 * This webview is the VS Code equivalent of the IntelliJ PluginSettingsComponent dialog: a
 * provider-aware settings surface that shows only the relevant model selector and offers a live
 * dropdown of discovered Copilot models. See AGENTS.md cross-host parity rules.
 */

import type { ReviewGuidanceProfile } from './reviewGuidanceProfiles';
import type { NotificationHealth } from './notifications';

export {
    ANTIGRAVITY_MODEL_SUGGESTIONS,
    buildAntigravityModelsMessage,
    mergeAntigravityModelOptions,
    type AntigravityModelsMessage,
} from './antigravity';

export type Provider = 'claude' | 'copilot' | 'antigravity';

export interface ClaudeModelOption {
    label: string;
    id: string;
}

/** Claude model presets. Mirrors CLAUDE_MODELS in IntelliJ's CopilotModelSelector. */
export const CLAUDE_MODEL_OPTIONS: ClaudeModelOption[] = [
    { label: 'CLI default (unset)', id: '' },
    { label: 'Haiku — fastest', id: 'claude-haiku-4-5-20251001' },
    { label: 'Sonnet — balanced', id: 'claude-sonnet-4-6' },
    { label: 'Opus — most thorough', id: 'claude-opus-4-7' },
];

/** Claude second-reviewer presets. Mirrors CLAUDE_SECOND_REVIEWER_MODELS in CopilotModelSelector. */
export const CLAUDE_SECOND_REVIEWER_OPTIONS: ClaudeModelOption[] = [
    { label: 'Off', id: '' },
    ...CLAUDE_MODEL_OPTIONS.slice(1),
];

/** Fallback Copilot model IDs when SDK discovery is unavailable. Mirrors COPILOT_MODEL_SUGGESTIONS. */
export const COPILOT_MODEL_SUGGESTIONS: string[] = [
    'claude-sonnet-4.6', 'claude-opus-4.7', 'claude-opus-4.8', 'gpt-5.5', 'gpt-5.4',
];

/** Reasoning-effort levels accepted by `copilot --reasoning-effort`. Mirrors COPILOT_EFFORTS. */
export const COPILOT_EFFORTS: string[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

export const GITHUB_BASE_URL_ERROR = 'GitHub base URL must be an HTTPS origin without credentials, a port, path, query, or fragment.';
export interface SettingsState {
    provider: Provider;
    reviewModel: string;
    reviewModelCopilot: string;
    reviewModelAntigravity: string;
    reviewEffort: string;
    githubBaseUrl: string;
    copilotInheritMcp: boolean;
    copilotAutoEnableMcpOnReview: boolean;
    copilotConfigDir: string;
    reviewFocusAreas: string;
    reviewCustomInstructions: string;
    reviewGuidanceGlobs: string[];
    reviewGuidanceProfiles: ReviewGuidanceProfile[];
    activeReviewGuidanceProfileId: string;
    /** Remembered instructions keyed by lowercase `owner/repo`. */
    repositoryReviewInstructions: Record<string, string>;
    reviewSelfCritique: boolean;
    reviewSupervisorEnabled: boolean;
    reviewRulesDirectory: string;
    reviewBuiltInRules: boolean;
    reviewSecondReviewerModelClaude: string;
    reviewSecondReviewerModel: string;
    reviewSecondReviewerModelAntigravity: string;
    reviewSecondReviewerEffort: string;
    experimentalIntellijAssistedReview: boolean;
    experimentalVsCodeCodeIntelligence: boolean;
    notificationsEnabled: boolean;
    notifyReviewRequested: boolean;
    notifyStarredRepos: boolean;
    notificationPollMinutes: number;
    notificationHealth: NotificationHealth;
}

export function normalizeProvider(value: unknown): Provider {
    if (value === 'copilot') return 'copilot';
    if (value === 'antigravity') return 'antigravity';
    return 'claude';
}

export function normalizeGithubBaseUrl(value: string): string {
    const candidate = value.trim().replace(/\/+$/, '');
    if (candidate === '') return 'https://github.com';
    try {
        if (candidate.endsWith(':')) throw new Error(GITHUB_BASE_URL_ERROR);
        const url = new URL(candidate);
        if (
            url.protocol !== 'https:'
            || url.username !== ''
            || url.password !== ''
            || url.port !== ''
            || url.pathname !== '/'
            || url.search !== ''
            || url.hash !== ''
        ) {
            throw new Error(GITHUB_BASE_URL_ERROR);
        }
        return url.origin;
    } catch {
        throw new Error(GITHUB_BASE_URL_ERROR);
    }
}

export function profileNameError(value: string): string | null {
    return value.trim() === '' ? 'Enter a profile name.' : null;
}

/**
 * Builds the ordered, de-duplicated list of Copilot model options to show in the dropdown:
 * discovered models (or the hardcoded suggestions when discovery returned nothing), with the
 * currently-saved value appended if it isn't already present (so a custom/older ID still shows as
 * selected). Blank IDs are excluded — "CLI default" is rendered separately.
 */
export function mergeCopilotModelOptions(discovered: string[], current: string): string[] {
    const base = discovered.length > 0 ? discovered : COPILOT_MODEL_SUGGESTIONS;
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const id of [...base, current]) {
        const trimmed = id.trim();
        if (trimmed === '' || seen.has(trimmed)) continue;
        seen.add(trimmed);
        merged.push(trimmed);
    }
    return merged;
}

/** Host → webview message carrying a refreshed Copilot model list. */
export interface ModelsMessage {
    type: 'models';
    ok: boolean;
    /** True for the automatic refresh on open: update the list without a status toast on success. */
    quiet: boolean;
    message: string;
    copilotModels: string[];
}

/**
 * Builds the `models` message for a refresh. Only `source === 'ACCOUNT'` counts as a fresh live
 * catalog (`ok: true`); `CLI_HELP` preserves any previously loaded `ACCOUNT` list (`previous`) or
 * surfaces CLI defaults with a stale-list warning when no account list has ever loaded.
 */
export function buildModelsMessage(
    discovered: string[],
    previous: string[] | null,
    current: string,
    quiet: boolean,
    source: 'ACCOUNT' | 'CLI_HELP' | 'NONE' = discovered.length > 0 ? 'ACCOUNT' : 'NONE',
    failureReason = '',
): ModelsMessage {
    const hasPrevious = previous !== null && previous.length > 0;
    const reasonDetail = failureReason.trim();
    const reasonSuffix = reasonDetail ? ` (${reasonDetail})` : '';

    if (source === 'ACCOUNT' && discovered.length > 0) {
        return {
            type: 'models',
            ok: true,
            quiet,
            message: `${discovered.length} models available to your Copilot account.`,
            copilotModels: mergeCopilotModelOptions(discovered, current),
        };
    }

    if (source === 'CLI_HELP' && discovered.length > 0 && !hasPrevious) {
        return {
            type: 'models',
            ok: false,
            quiet,
            message: `Could not load your account's models${reasonSuffix}; showing CLI defaults, which may miss newer models.`,
            copilotModels: mergeCopilotModelOptions(discovered, current),
        };
    }

    const message = hasPrevious
        ? `Could not refresh Copilot models${reasonSuffix}. Showing the last loaded list.`
        : `Could not load Copilot models${reasonSuffix}. Showing suggestions.`;
    return {
        type: 'models',
        ok: false,
        quiet,
        message,
        copilotModels: mergeCopilotModelOptions(hasPrevious ? previous : [], current),
    };
}

/** Escapes a string for safe interpolation into HTML text/attribute contexts. */
export function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export { buildSettingsHtml } from './settingsViewHtml';
