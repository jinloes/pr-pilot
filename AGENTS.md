# PR Pilot Agent Guide

Operational guide for coding agents working in this repository.

## Source of truth split

- `AGENTS.md` (this file): workflow, testing, coding conventions, and cross-host sync obligations.
  Loaded on every turn — keep under 10,000 LF bytes (`scripts/agent-docs.mjs` enforces this).
- `ARCHITECTURE.md`: system boundaries, local data files, and an index of design constraints in
  `docs/architecture/*.md` (settings live in `docs/architecture/settings.md`).
- `CODEMAP.md`: task entry points and cross-module paths, plus per-module maps in
  `docs/codemap/*.md`.
- Treat `AGENTS.md` files as the only agent instruction files in this repo (`intellij-plugin/`,
  `webview/`, and `vscode-extension/` add directory rules — read the nested file before editing
  there). Read `ARCHITECTURE.md` or `CODEMAP.md` only when needed, then open just the relevant
  `docs/architecture/*.md` or `docs/codemap/*.md` topic file.

## Context-window efficiency (264k budget)

Keep the working set comfortably inside a **264k-token context window**:

- Scope reads and searches: use narrow directory/glob searches and `view_range` on larger files.
  `.ignore` hides build, staged, report, and snapshot artifacts from ripgrep.
- Filter inner-loop test runs before full suites:
  - JVM: `./gradlew :<module>:test --tests "*MyClassTest*"` (inline stack/assertion diffs).
  - VS Code extension: `npm --prefix vscode-extension run test:unit -- <name-substring>`
    (`--verbose` for full `spec` output).
  - Webview: `npm --prefix webview run test:logic -- <name-substring>` or
    `npx --prefix webview vitest run src/components/Foo.test.tsx`.
- Keep sizes bounded (`scripts/agent-docs.mjs`, `scripts/file-budgets.mjs`,
  `scripts/prompt-budgets.mjs`, `scripts/verify.mjs`):
  - **Doc caps (`agent-docs.mjs`):** `AGENTS.md` <= 10 KB, nested `*/AGENTS.md` <= 8 KB, topic docs
    <= 20 KB, corpus <= 350 KB (prune stale prose rather than splitting forever).
  - **Prompt caps (`prompt-budgets.mjs`):** hard LF-byte ceilings and anti-choreography lint on
    `review-engine/src/main/resources/review-prompts/**` and `review-rules/**`.
  - **Advisory code/test targets (`file-budgets.mjs`):** source <= 32 KB and tests <= 20 KB
    (`warnings` only; `LEGACY_CEILINGS` quiets larger files). Split only along real responsibility
    seams, never artificially (use `view_range` on larger files).

## Maintenance rule

Update docs with each coding task:

- Update `CODEMAP.md` or `docs/codemap/*.md` when documented files or entry points change.
- Record non-obvious constraints as a `###` section in `docs/architecture/*.md`, indexed under
  `ARCHITECTURE.md` "Key design decisions".
- Add new persisted settings to `docs/architecture/settings.md`.
- Update `docs/architecture/local-data.md` (and `ARCHITECTURE.md` if file names change) when
  persistent files change.
- Update `diagrams/*.md` and `diagrams/README.md` when boundaries, persistence, or workflows change.
- Keep file inventories in `docs/codemap/*.md`, design rules in `docs/architecture/*.md`, and each
  topic doc under 20,000 LF bytes.

## Host parity obligations

### The capability rule

**Engine capabilities are defined once and exposed everywhere** on the engine interfaces:

- `github-engine`: `com.jinloes.prpilot.engine.GitHubEngineApi`
- `review-engine`: `com.jinloes.prpilot.engine.ReviewEngineApi`

Each interface maps Java method names to JSON-RPC wire names in `RPC_METHODS`.
`sidecar/StdioJsonRpcServer` (`StdioJsonRpcServerGitHubHandlers`,
`StdioJsonRpcServerReviewHandlers`, `StdioJsonRpcServerAsyncReviewHandlers`) registers a handler for
every entry, and `SidecarBootstrapService.CAPABILITY_METHODS` groups every wire name under a logical
capability advertised in `initialize`.

- **Server enforcement:** `EngineCapabilityCoverageTest` (`sidecar`) fails if a capability lacks a
  wire name, handler registration, or `CAPABILITY_METHODS` entry, or if an undeclared method is
  exposed.
- **Client enforcement:** `vscode-extension/test/wireCatalog.test.ts` fails if
  `vscode-extension/src/sidecar*.ts` lacks a method for a wire name, calls an undeclared one, or
  drifts from `CAPABILITY_METHODS` in `REQUIRED_CAPABILITIES`.

### Parity requirements and modularity guardrails

- **Required:** every capability lives in `core`, `github-engine`, or `review-engine` and is
  reachable by every host. Never add host-local GitHub HTTP, fallback transport, or CLI-spawning
  review logic in `vscode-extension/` or `intellij-plugin/`.
- **UI lag must be recorded:** tests prove wire reachability, not UI consumption. If one host does
  not yet surface a new capability, call that out in the PR description (and document genuine
  platform constraints in `docs/architecture/*.md` + `ARCHITECTURE.md`).
- **VS Code support floor:** VS Code is a first-class host; the sidecar is its only transport, and
  user-facing engine features must ship with a VS Code path or a documented gap.
- **Guardrails:**
  1. No IntelliJ types in `core`, `github-engine`, or `review-engine`.
  2. Engine interface first, host wiring second.
  3. `webview/` stays host-neutral; `webview/src/bridge/types.ts` is the host↔UI contract.
  4. Prefer retiring `MIRRORS` entries in `scripts/host-mirrors.mjs` by moving shared logic into an
     engine capability. Notifications (`reviews/status`, `reviews/chunk`, `reviews/chatChunk`)
     remain listed because engine interfaces declare requests only.

## Hybrid review harness

Enforced by `scripts/prompt-budgets.mjs` and `HybridHarnessContractTest`:

- **Contracts over choreography:** prompts specify evidence gates, untrusted-data boundaries, and
  output schema — never blanket full-file read mandates, fixed sibling-file counts, declaration-only
  read recipes, or fixed tool-wave counts.
- **Bounded prompt prefix:** keep `review-prompts/**` within `prompt-budgets.mjs` ceilings; condense
  existing prose or use trigger-gated `review-rules/*.yaml` rather than growing always-sent text.
- **Provider system-prompt parity & meters:** replace vendor coding-agent system prompts across
  Claude (`--system-prompt`), Copilot (`SystemMessageMode.REPLACE`), and Antigravity
  (`excludeDefaultComponents: true`), exposing explicit session turn/tool budgets.
- **Non-crowding hygiene:** rank `"issue"` above `"suggestion"`/`"note"` at equal severity and cap
  non-`"issue"` hygiene suggestions (`MAX_HYGIENE_SUGGESTIONS`) so nits never crowd out bugs.

## Testing conventions

Include tests for every new/modified non-UI method:

1. Cover happy, edge, and error paths on changed services, utilities, models, and static helpers.
2. Widen `private` methods to package-private only when needed for tests (never `public`).
3. Place JUnit 5 + AssertJ tests in `<module>/src/test/java/com/jinloes/prpilot/`, grouped by
   `@Nested` classes named after the method under test.
4. Split large test classes (~20 KB) along logical areas into `<Class><Area>Test` files sharing a
   package-private `<Class>TestSupport` when natural seams exist.
5. Use `@BeforeEach`/`@AfterEach` + `Files.createTempDirectory`; never write to `~/.pr-pilot`.

## Required verification commands

Use Node from `.nvmrc` (`>= 26.0`). Run `./gradlew spotlessApply` after Java edits, then:

```bash
node scripts/verify.mjs --uncommitted  # inner-loop: uncommitted/untracked changes (--since HEAD)
node scripts/verify.mjs                # all changes vs origin/main, incl. uncommitted
node scripts/verify.mjs --dry-run      # show planned checks and notes only
node scripts/verify.mjs --all          # full local suite; run before opening a PR
```

`verify.mjs` maps changed paths to the smallest covering set (affected JVM `check` tasks,
webview/extension lint+typecheck+tests, cross-toolchain tests, and in-process doc / file-budget /
Playwright checks), printing one line per passing check and only failure tails. Update `planChecks`
when module dependencies or cross-toolchain tests change; CI-only checks live in `docs/architecture/ci.md`.

## Coding rules

- Prefer Apache Commons helpers (`CollectionUtils`, `StringUtils`, `Strings.CS`,
  `StringEscapeUtils`) over hand-rolled equivalents.
- Keep `core` models plain JavaBeans serialized via Jackson bean introspection — no Kotlin,
  `kotlinx.serialization`, or `jackson-module-kotlin`.
- Build Java JSON through Jackson `ObjectMapper` (including test fixtures, except intentional
  malformed-JSON tests); never concatenate raw JSON strings.
- Follow Google Java Style (Spotless-enforced), avoid FQNs in method bodies, keep imports explicit,
  and comment only non-obvious "why".
- Never include `Co-Authored-By` trailers in commit messages.

## Keep the repository company-neutral

Code, prompts, built-in rules, checklists, tests, fixtures, docs, and diagrams must not name any
employer or internal system (products, services, repos, bot logins, hostnames, URLs, ticket keys,
URNs, build tools, or guide paths). Use neutral placeholders (`acme/widgets`, `urn:example:…`,
`.review/ai-agent/*.md`, `svc-review-bot`), express real-PR review gaps as generic defect patterns,
keep repo-specific rules in `reviewGuidanceGlobs`, and scan changes before finishing.

