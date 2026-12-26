# PR Pilot

PR Pilot is a dual-host code review assistant for GitHub pull requests:

- IntelliJ plugin (`intellij-plugin`)
- VS Code extension (`vscode-extension`)

It helps you discover PRs, generate AI-assisted reviews (Claude, Copilot, or Antigravity), edit comments, and submit review drafts.

See [PRODUCT.md](PRODUCT.md) for supported workflows, host differences, limitations and roadmap, and
the [feature specs](docs/features/README.md) for how each feature works.

> **Beta availability:** PR Pilot is prerelease software distributed through
> [GitHub Releases](https://github.com/jinloes/pr-pilot/releases), not an IDE marketplace. Install
> only a release marked **Pre-release**. Each published beta includes an IntelliJ plugin ZIP and a
> VS Code VSIX. If the releases page has no prerelease, there is currently no installable beta.

## What it does

- Lists pull requests by scope (current repo, review-requested, assigned, authored)
- Generates structured code review feedback with inline comments
- Supports chat over PR context (title/body, diff, generated review)
- Saves and restores pending review drafts
- Uses temporary git worktrees for accurate PR-branch context
- Supports background PR notifications in both hosts

## Install a beta

### Prerequisites

Both hosts require:

- Git
- [GitHub CLI](https://cli.github.com/) authenticated to the account that can access the pull
  requests you want to review
- One authenticated review provider:
  - Claude Code CLI (`claude`)
  - GitHub Copilot CLI (`copilot`)
  - Antigravity CLI (`agy`)

The VS Code extension also requires Java 21 or newer to run its bundled sidecar. IntelliJ uses the
IDE runtime and does not launch the sidecar.

Run these preflight checks in a terminal:

```bash
git --version
gh --version
gh auth status
java -version       # required for VS Code; verify the major version is 21 or newer
claude --version    # if using Claude
copilot --version   # if using Copilot
agy --version       # if using Antigravity
```

If `gh auth status` fails, run `gh auth login`. For provider sign-in, run `claude auth login`,
`copilot login`, or `agy`. PR Pilot's first-run checklist verifies the selected binary before loading the PR
list. When a provider has no safe non-interactive authentication status command, the checklist
labels authentication as **unverified** instead of claiming it is ready. Claude probe timeouts,
execution failures, and unsupported commands also remain non-blocking and unverified; only a
conclusive signed-out response blocks onboarding.

### IntelliJ IDEA

1. Open the latest **Pre-release** on the
   [releases page](https://github.com/jinloes/pr-pilot/releases) and download its IntelliJ `.zip`
   asset. Do not unzip it.
2. In IntelliJ IDEA, open **Settings/Preferences > Plugins**.
3. Select the gear menu, choose **Install Plugin from Disk**, and select the downloaded ZIP.
4. Restart the IDE when prompted.
5. Open **Tools > Open PR Pilot** (or click **PR Pilot** in the tool window stripe) to open PR
   Pilot in a main editor tab.

### VS Code

1. Open the latest **Pre-release** on the
   [releases page](https://github.com/jinloes/pr-pilot/releases) and download its `.vsix` asset.
2. In VS Code, open **Extensions**, select the **...** menu, choose **Install from VSIX**, and select
   the downloaded file. Alternatively, run:

   ```bash
   code --install-extension /path/to/pr-pilot-version.vsix
   ```

3. Reload VS Code when prompted.
4. Open PR Pilot from the Activity Bar or run **PR Pilot: Open PR Pilot** from the Command Palette.

### Configure a review provider

- **IntelliJ IDEA:** open **Settings/Preferences > Tools > PR Pilot**.
- **VS Code:** run **PR Pilot: Open Settings** or use the settings button in the PR Pilot view.

Select **Claude**, **Copilot**, or **Antigravity** as the review provider. Keep the default model initially; model,
reasoning-effort, and MCP options are advanced controls. PR Pilot checks the selected provider CLI
during onboarding and again before generating a review. Settings remain available from the setup
screen so you can switch providers.

To apply your own review rules everywhere, set **Rules folder** to an absolute local folder of
`.md`, `.yaml`, and `.yml` files (up to 50). A YAML rule with `name`, `description`, `trigger`, and
`prompt` runs only when one quick check finds its trigger matches the pull request; any other file
always runs. Read-only agents apply selected rules (up to three structured rules per batch,
25 rules per review), and
its findings are labeled `(rule: <name>)`.

Built-in rules check for stale async results, hidden partial batch failures, missing versus
explicit update values, work that violates cancellation guarantees, and changed behavior
that breaks existing callers. They require concrete failure paths, not just matching syntax.

Other built-in checks include reusing an existing helper instead of duplicating it,
using the repository's existing framework for filtering, sorting, or paging instead of adding a
parallel one, not hiding a missing telemetry value behind a default, not joining values with a delimiter that
can appear inside them, and not fanning out per-element work that can overrun a fixed budget such
as a deadline or workflow history limit, and not publishing "done" state before an await that
lets a concurrent caller act on it, and not passing an entity as a raw ID in a new API when the
codebase already has a typed identifier such as a URN for it. They run the same way. Turn them off with
**Use PR Pilot's built-in review rules**, or put a rule with the same `name` in your folder to
replace one (or turn it off with `enabled: false`).

## Complete your first review

1. Open the local GitHub repository that contains the pull request.
2. Open PR Pilot, choose a pull-request scope, and select a pull request.
3. Confirm the provider readiness message, then select **Generate Review**.
4. Inspect the summary and inline comments, edit or remove anything you do not want to publish, and
   save the pending draft. PR Pilot also autosaves later edits to an existing draft.
5. Choose **Approve**, **Comment**, or **Request Changes**, review the confirmation, and submit the
   GitHub review.

**Verify** checks one comment in a fresh session with your configured provider. It includes
PR context and the selected finding, but not earlier chat turns or the rest of the review.
Expand **Review activity** for details if a check failed or was skipped. A partial review
with no findings does not mean the omitted checks passed.

When deleting a comment, you can optionally give a reason. PR Pilot stores only local counts
by reason in the webview, not comment text or PR identifiers.

AI output can be incomplete or wrong. Review every comment and the underlying diff before
submitting.

## Data and privacy

- GitHub authentication is sourced through `gh`; tokens stay inside the shared GitHub engine and
  are not returned to either host or persisted by PR Pilot.
- The selected local provider CLI receives the pull-request prompt and context needed to generate a
  review. Its data handling follows that provider and account's configuration.
- PR Pilot creates temporary local git worktrees for PR branch context and removes them when the
  review workspace is released.
- Pending review comments are stored as GitHub pending reviews. Until GitHub confirms a save, each
  host keeps a copy of the draft text in its own settings storage, for up to 20 pull requests.
- PR Pilot also keeps small local indexes and a text-free review outcome log. IntelliJ keeps its
  indexes under `~/.pr-pilot`, VS Code keeps them in its own storage, and both write the log to
  `~/.pr-pilot`.

See [ARCHITECTURE.md](ARCHITECTURE.md#local-data-files) for the exact local files and retained
fields.

## Troubleshooting

### GitHub authentication or access fails

Run `gh auth status`. If needed, run `gh auth login`, select the correct account, and retry. For a
404, verify the pull-request URL and that the active account can access its repository.

### The provider CLI is unavailable

Run `claude --version`, `copilot --version` or `agy --version` in a new terminal. Install or
authenticate the selected CLI if the command fails, then restart the IDE so it inherits the updated
`PATH`.

### VS Code reports a Java or sidecar error

Run `java -version` in the environment that launches VS Code and confirm Java 21 or newer is first
on `PATH`, then reload the VS Code window. Reinstall the VSIX if the bundled sidecar is reported as
missing or corrupt.

### PR branch or worktree setup fails

Confirm the open folder is a git clone with the expected GitHub `origin`, then refresh its remote
references:

```bash
git remote -v
git fetch origin
```

Retry the PR after resolving authentication, network, or local filesystem errors. Do not manually
edit PR Pilot's temporary worktrees.

### A draft needs recovery

Reopen the same pull request in PR Pilot; it loads an existing GitHub pending review when one is
available. If the local draft index is unavailable, the GitHub pending review remains the source of
truth and can also be inspected on the pull request in GitHub. Avoid deleting files under
`~/.pr-pilot` while recovering a draft.

## Beta feedback

Report bugs, installation failures, and workflow feedback in
[GitHub Issues](https://github.com/jinloes/pr-pilot/issues). Include the host, PR Pilot version,
provider, reproduction steps, and relevant error text. Do not include credentials, private source
code, or sensitive pull-request content.

## Repository layout

- `core/` - Plain Java 21 shared models and diff-coverage trailer used by both hosts
- `github-engine/` - Plain Java 21 GitHub engine for both hosts: discovery, context, diffs and drafts
- `review-engine/` - Plain Java 21 provider invocation, prompt construction, pipeline, and worktrees
- `intellij-plugin/` - IntelliJ host integration
- `review-benchmark/` - Developer CLIs that measure review recall against a reference reviewer's comments and on
  [ReviewBench](https://github.com/review-bench/ReviewBench)
- `sidecar/` - Thin stdio JSON-RPC process adapter used by the VS Code extension
- `vscode-extension/` - VS Code host integration
- `webview/` - Shared React webview UI
- `diagrams/` - Mermaid architecture, PR discovery, and review-generation diagrams
- `.github/workflows/` - CI, release, CodeQL, dependency review, workflow lint, and nightly mutation
  workflows (constraints in `docs/architecture/ci.md`)
- `AGENTS.md` - Agent workflow, test requirements, and parity rules
- `ARCHITECTURE.md` - Architecture details and design constraints
- `CODEMAP.md` - Task-oriented implementation and test-file map

## Development requirements

- An installed JDK 21 (Gradle builds use it as the Java toolchain, and Spotless requires the Gradle
  daemon to run on JDK 21) and Java 21+ at VS Code extension runtime
- Node.js 26.0 or newer (`.nvmrc` pins `26.13.1`; the packaged VS Code extension runs on Node.js
  20.17+)
- npm
- GitHub CLI (`gh`) authenticated (`gh auth login`)
- Optional for runtime review providers:
  - Claude CLI (`claude`)
  - GitHub Copilot CLI (`copilot`)
  - Antigravity CLI (`agy`)

The IntelliJ plugin calls `github-engine` directly in the IDE JVM. The VS Code extension bundles
the sidecar JAR and launches it with `java`; it checks protocol compatibility and required
capabilities during activation. If Java 21+ is unavailable, PR Pilot reports an actionable setup
error instead of falling back to a separate TypeScript GitHub implementation.

## Local development

### Build IntelliJ plugin

```bash
./gradlew :intellij-plugin:buildPlugin
```

Compilation, unit tests, packaging, and CI use the pinned IntelliJ **2026.1.5.1** SDK,
regardless of installed IDEs or `ideaLocalPath`. Ordinary reviews remain supported on
2026.1; the separate local-development sandbox requires build **262** (2026.2) or newer.
This sandbox configuration alone does not enable deep semantic reviews.

For local IDE development:

```bash
# Launch-free diagnostics and selector/wiring tests
./gradlew :intellij-plugin:testSandboxIdeSelection :intellij-plugin:printSandboxIdeSelection
# Explicitly launch the local-development sandbox
./gradlew :intellij-plugin:runIdeLocal
```

In IntelliJ, the shared `Run PR Pilot IntelliJ Plugin (runIdeLocal)` run configuration launches the same task.

An absolute `ideaLocalPath` override takes precedence, for example:

```bash
./gradlew :intellij-plugin:printSandboxIdeSelection \
  -PideaLocalPath="$HOME/Applications/IntelliJ IDEA.app"
```

An invalid, missing, malformed, or older explicit override fails without falling back;
correct it or omit it. Without an override, the selector inspects only direct
`IntelliJ*.app` children of `~/Applications` and `/Applications` on macOS, and direct `IntelliJ*`
folders of `%LOCALAPPDATA%\Programs` and `%ProgramFiles%\JetBrains` on Windows, including unversioned
and EAP applications. It compares complete numeric builds from `product-info.json`,
not names or modification times; equal builds are ordered by canonical path and
aliases are deduplicated. Invalid discovered candidates are reported and skipped.
Linux requires an explicit override.

No eligible local installation is needed for ordinary compilation/check. Local
selection fails only when requested and never downloads a substitute IDE.
`runIdeLocal` uses its own Gradle-managed runtime and sandbox; it does not modify the
installed IDE's normal configuration or plugins. The original `runIde` remains the
pinned-SDK runner. Neither task is launched automatically by build/check.

Output:

- `intellij-plugin/build/distributions/*.zip`

### Compare prompt and rule changes

Run `node scripts/compare-prompts.mjs --suite quick` from the repository root to compare HEAD
with local resources. The default uses synthetic recordings, not a provider. Markdown goes to
stderr; use `--output report.json` for a new JSON report. See the
[benchmark guide](docs/architecture/review-benchmarks.md#paired-prompt-comparisons) for rule
ablation, held-out cases, and opt-in live model comparisons.

### Measure review recall against a reference reviewer

List PRs (`owner/repo#N` or PR URLs, one per line) in a file and keep local clones under
`<repos-root>/<repo>`. The benchmark reviews the commit the reference reviewer first reviewed and writes Markdown and
JSON reports under `build/review-benchmark/<timestamp>/`. `--reviewer-login-prefix` (required) names
the reference reviewer: inline comments from logins starting with it, case-insensitively, are the
expected findings.

```bash
./gradlew :review-benchmark:reviewBenchmark \
  --args="--prs prs.txt --repos-root ~/src --provider copilot --model <model> --reviewer-login-prefix svc-review-bot"
```

Run with `--args="--help"` for the matching window, judge, and output options. Add `--chunked` to
review large diffs file by file with the hosts' larger 1 MB chunked-review diff, or
`--no-call-sites` to measure recall without base-commit call-site context. The report also gives
recall on complete diffs only, since a finding in a file the size limit dropped cannot be matched.
For pull requests over GitHub's diff size limits, the hosts, like the benchmark, render the diff from
the local repository. Model output varies between runs, so pass `--repeat N` to
run the whole set N times; a `-summary.md` report gives recall per run with the mean, minimum, and
maximum, plus matched findings per pull request in each run. A "Pipeline stages" section records
each status line that carries a finding count, such as the draft count before validation and how
many findings validation kept, so a low score shows whether findings were never raised or were
dropped during validation. A "Dropped by validation" section lists each finding the critique
removed, marked `near miss` when it sat within the line window of a reference finding PR Pilot missed in
the same file.

The engine reads only built-in guidance files (`AGENTS.md`, `CLAUDE.md`, contributing and PR
templates) unless guidance globs are configured. Pass `--guidance-glob GLOB` (repeatable) to read
more from each PR's base commit, for example a repository that keeps review rules elsewhere:

```bash
./gradlew :review-benchmark:reviewBenchmark \
  --args="--prs prs.txt --repos-root ~/src --provider copilot --reviewer-login-prefix svc-review-bot --guidance-glob '.review/ai-agent/*.md'"
```

Pass `--rules-dir DIR` to apply a local rules folder the same way the **Rules folder** setting does
(rules selected by trigger, up to three per agent), `--no-builtin-rules` to skip the built-in rules,
and `--supervisor` to include coverage follow-ups.

### Score reviews on ReviewBench

[ReviewBench](https://github.com/review-bench/ReviewBench) is GitHub's open code-review benchmark:
real pull requests with curated golden findings and an LLM judge that scores precision and recall.
`scripts/reviewbench.mjs` runs it locally, using your Copilot seat for both the PR Pilot reviews and
the judge:

```bash
node scripts/reviewbench.mjs --limit 1                 # one-PR smoke test
node scripts/reviewbench.mjs                           # 25-PR test set
node scripts/reviewbench.mjs --set full --rounds 3     # 219 PRs, three runs
node scripts/reviewbench.mjs -- --model gpt-5.5 --chunked   # reviewer options after --
```

The script clones ReviewBench at a pinned commit into `build/reviewbench/ReviewBench`, reviews each
pull request at its head commit from the `review-bench` mirrors (clones are cached in
`build/reviewbench/repos`), writes findings to `<run>/findings/round-N/`, and runs ReviewBench's
`npm run judge` once per round. Scores and per-finding details land in `<run>/scoring/`. A run
directory defaults to `build/reviewbench/runs/<timestamp>`; pass `--run DIR` to resume an
interrupted run, which skips pull requests that already have findings, or `--run DIR --skip-review`
to re-judge. Judging stops when any review failed, because a partial set overstates recall.

The judge authenticates with `COPILOT_GITHUB_TOKEN` or `gh auth token`, and uses
`claude-sonnet-5` (the official judge model) through `https://api.githubcopilot.com`; change them
with `--judge-model` and `--copilot-base-url`. Expect several minutes and several premium requests
per pull request. Scores from a different judge provider are not comparable with the public
leaderboard, and ReviewBench publishes only its own runs, so treat these numbers as internal.

After judging, the script writes `<run>/report.md`: each metric's mean and range across rounds,
recall by severity and category, every golden finding not caught in all rounds, and the false
positives. Each miss shows our findings near it and any finding the critique dropped near it
(recorded in `<run>/diagnostics/`), which separates detection gaps from validation drops. To check a
prompt or pipeline change, pass `--baseline <earlier run>`; the comparison only calls a change
beyond noise when the two runs' per-round ranges do not overlap, so use `--rounds 3` or more for
both. Re-render a report from existing scores with:

```bash
node scripts/reviewbench-report.mjs --run build/reviewbench/runs/new --baseline build/reviewbench/runs/old
```

Iterate on a few pull requests (`-- --only <key> --only <key>`), then confirm on the full set before
keeping a change, so it does not overfit the pull requests you studied.

### Build webview assets

```bash
cd webview
npm ci
npm run build
```

### Build/test VS Code extension

```bash
cd vscode-extension
npm ci
npm run build
npm run test:unit
```

`npm run test:integration` activates the extension inside a downloaded VS Code 1.90 (the minimum
supported version) and checks its commands and sidecar handshake. It stages the webview and sidecar
first, so build them before running it (`npm run build` in `webview/`,
`./gradlew :sidecar:bootJar`); on Linux without a display, run it under `xvfb-run -a`.

### Package VS Code extension (`.vsix`)

This builds and stages the Java sidecar and shared webview assets before packaging.

```bash
./gradlew :sidecar:bootJar

cd webview
npm ci
npm run build

cd ../vscode-extension
npm ci
npm run package:vsix
```

## Verification commands

`scripts/verify.mjs` runs the checks affected by your changes (see `AGENTS.md`). Use Node from
`.nvmrc`:

```bash
./gradlew spotlessApply          # after Java edits
node scripts/verify.mjs          # checks affected by changes vs origin/main, incl. uncommitted
node scripts/verify.mjs --all    # everything; run before opening a PR
```

Coverage and mutation reports are opt-in locally:

```bash
./gradlew check jacocoAggregateReport -Pcoverage  # build/reports/jacoco/aggregate/
(cd webview && npm run test:coverage)              # webview/coverage/{logic,component}/
(cd vscode-extension && npm run test:coverage)     # vscode-extension/coverage/
./gradlew :core:pitest :review-engine:pitest       # <module>/build/reports/pitest/
(cd webview && npm run test:mutation)              # webview/reports/mutation/
```

## CI and release workflow

Continuous integration runs via `.github/workflows/ci.yml` on pushes to `main`, pull requests, and
manual dispatch. Its job names are the checks a pull request must pass:

- **Gradle check** - Spotless, every module's `check` with JaCoCo coverage, and offline prompt
  comparisons
- **IntelliJ plugin** - Plugin build and IntelliJ Plugin Verifier against the pinned platform
- **Webview** - Lint, typecheck, unit and component tests with coverage, accessibility tests, and
  build
- **Webview visual regression** - Playwright screenshot tests inside the pinned Playwright container
  image, which the committed baselines are rendered in
- **VS Code extension** - Lint, typecheck, unit tests with coverage, the Java 21 sidecar protocol
  smoke test, and packaged `.vsix` content checks
- **VS Code extension host smoke** - Activates the extension in VS Code 1.90 and checks its commands
  and sidecar capabilities
- **Host checks** (Windows and macOS) - Provider-binary, worktree-path, extension test, and
  packaging checks
- **Lint workflows** and **zizmor** (`workflow-lint.yml`) - actionlint, shellcheck, the Playwright
  image pin check, and a workflow security audit
- **Dependency review** (`dependency-review.yml`) - Fails when a pull request's npm lockfile changes
  add a runtime dependency with a known vulnerability of moderate severity or higher

Report-only signals: changed-line coverage on pull requests (job summary and annotations), a
non-blocking full Windows test run, CodeQL code scanning (`codeql.yml`), and nightly PIT and Stryker
mutation testing (`mutation.yml`). `docs/architecture/ci.md` records the design constraints behind
these jobs.

Releases are tag-driven via `.github/workflows/release.yml`.

What the workflow does:

1. Runs the visual regression tests in the same Playwright container as CI
2. Sets up Java 21 and Node from `.nvmrc` for the exact tagged commit, restoring no caches
3. Runs Gradle formatting/checks and JVM tests
4. Runs webview lint, typecheck, unit tests, accessibility tests, and build
5. Runs VS Code extension lint, typecheck, and unit tests, verifies the IntelliJ plugin against
   every recommended IDE, and runs the sidecar protocol smoke test
6. Builds both installable artifacts and verifies their packaged contents
7. Creates a GitHub Release and uploads both artifacts from a separate job, only after every
   verification step passes

If verification fails, the workflow stops before the GitHub Release upload. Fix the failure on a new
commit and create a new tag; do not move or reuse a published tag.

Release tags must be `vX.Y.Z` or `vX.Y.Z-rc.N`. The workflow derives that version once and injects it
into both the IntelliJ plugin and VSIX manifests. Linux runs the full verification suite; Windows and
macOS CI run targeted provider-binary, worktree-path, extension test, and packaging checks. These
portable checks invoke npm through its JavaScript CLI and Gradle through the wrapper main class, so
Node never needs to spawn Windows `.cmd` or `.bat` shims.

### RC vs final release tags

- RC / prerelease: `vX.Y.Z-rc.N` (example: `v1.4.0-rc.1`)
- Final release: `vX.Y.Z` (example: `v1.4.0`)

The workflow marks tags containing `-rc.` as GitHub prereleases automatically.

### Typical release commands

```bash
git tag v1.4.0-rc.1
git push origin v1.4.0-rc.1

# later, final
git tag v1.4.0
git push origin v1.4.0
```

## Cross-host parity rule

User-facing behavior must stay aligned between IntelliJ and VS Code. If you update host-specific logic in one, update the corresponding implementation in the other (see `MIRRORS` in `scripts/host-mirrors.mjs`).

## Notes

- GitHub authentication and API behavior are shared in `github-engine`; hosts never receive or persist GitHub tokens.
- Review-provider CLI setup remains host-specific, while prompt and review semantics stay aligned.
- For system visuals, see `diagrams/`. For design constraints and persistence files, see
  `ARCHITECTURE.md`. For implementation entry points and related tests, see `CODEMAP.md`.

### IntelliJ-assisted review (experimental)

IntelliJ-assisted review is an optional, experimental mode that is off by default. It runs only on
macOS and Linux and requires a separate IntelliJ IDEA 262+ installation, a hand-written
`~/.pr-pilot/semantic-review.json`, and a manual worktree import per review. Ordinary reviews do not
need it. Enabling it, the native readiness protocol, and source-inventory verification are documented
in [docs/intellij-assisted-review.md](docs/intellij-assisted-review.md).
