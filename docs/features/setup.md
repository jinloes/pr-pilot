# Setup and AI providers

[← Feature specs](README.md)

**Goal:** get a new user from install to a working pull request list, with one AI provider ready.

## How it works

1. PR Pilot opens in an editor tab. IntelliJ runs the engines inside the IDE. VS Code first starts a
   bundled Java program (the sidecar), which needs `java` 21 or newer on `PATH`.
2. Each time the list loads, PR Pilot asks the GitHub CLI for a token (`gh auth token`, at most
   15 seconds) for the configured base URL, then searches for pull requests.
3. It then looks for the selected provider's CLI (`claude`, `copilot` or `agy`) in the usual install
   folders and on `PATH`. For Claude it also runs `claude auth status`, for at most 5 seconds. Copilot
   and Antigravity have no safe sign-in check, so they count as **unverified** and do not block.
4. If a check fails, a setup screen replaces the app, with a checklist, **Open Settings** and
   **Check status**. The list is blocked when `gh` is missing or signed out, the provider CLI is
   missing, Claude is signed out, or the first load fails. IntelliJ also blocks when its local draft
   index cannot be read. Both hosts show the `gh` sign-in command, and VS Code can run it.
5. After the first success, a message above the list says whether the provider's sign-in was checked.
6. Settings are in **Settings > Tools > PR Pilot** (IntelliJ, saved on Apply) or a PR Pilot settings
   tab (VS Code, saved on each change). The default provider is Claude, and each provider keeps its
   own model: `claude-sonnet-4.6` for Copilot, and the CLI's own default for the others. Reasoning
   effort (default `high`) applies only to Copilot.
7. Claude models are a fixed list. Copilot and Antigravity models come from the CLI when settings
   open, with the last good list shown meanwhile. Copilot gets up to 45 seconds, then a fallback.
8. **Check connection** gets the token, calls GitHub and shows the signed-in user.

## Code

| Part | File |
| --- | --- |
| Provider check | `review/ProviderSetupProbe.java`, `review/BinaryLocator.java` |
| GitHub token and connection check | `sidecar/github/GitHubAuthService.java` |
| Setup screen | `webview/src/components/Setup/SetupScreen.tsx`, `webview/src/components/Setup/setupRecovery.ts` |
| Choosing the setup reason | `ui/PRToolWindowFactory.java`, `vscode-extension/src/authError.ts` |
| Model lists | `review/CopilotModelDiscovery.java`, `review/AntigravityModelDiscovery.java` |
| Settings pages | `settings/PluginSettingsComponent.java`, `vscode-extension/src/settings.ts` |

See [Settings](../architecture/settings.md#summary) for every default and
[Providers](../architecture/providers.md) for how each CLI is run.

## Constraints

- The GitHub token stays in `github-engine`. Hosts never receive or store it.
- An unclear sign-in result must not block the user. Only a clear "signed out" does.
- Settings stay reachable from the setup screen, so the user can switch provider.
- Listing models sends no prompt, so it uses no quota.

## Costs and limits

1. **No provider, no list.** The GitHub search has finished by then, and its results are thrown away.
2. **The provider check runs on every load**, including each refresh. With Claude selected, that
   starts a process each time, and the list waits for it.
3. **VS Code does not name a missing `gh`.** It shows "Could not load pull requests" and ticks
   **Install GitHub CLI** as done. IntelliJ says what is missing and links to the install guide.
4. **Copilot and Antigravity sign-in problems stay hidden** until a review, chat or model list fails.
5. **Opening settings starts the Copilot CLI**, whichever provider is selected.
6. **Changing the provider or base URL does not reload an open list.**
7. **There is no setting for a CLI or Java path.** An unusual install location must be on `PATH`.
8. **VS Code's settings tab offers only listed models.** IntelliJ also accepts a typed Copilot or
   Antigravity model ID.

## Options to review

| Option | Improves | Cost or risk |
| --- | --- | --- |
| Show the list first, and ask for a provider at the first review | Fixes cost 1; on the [roadmap](../../PRODUCT.md#roadmap) | Users may open a pull request they cannot review yet |
| Check the provider again only when it changes or a review fails | Faster refreshes | A sign-out is noticed later |
| Choose the setup reason from the engine's status, not its message text | Fixes cost 3 | Both hosts and their tests change together |
| Ask only the selected provider for models | No unused Copilot process | The first switch to Copilot shows the fallback list for a while |
| Add settings for CLI paths | Fixes cost 7 | The setting names a program to run, so a repository must not be able to set it |

## Decisions

- **2026-11-06: Read Copilot models from a session.** The global list left out selectable models.
- **2026-08-24: Treat an unclear Claude sign-in check as unverified.** It must not block onboarding.
