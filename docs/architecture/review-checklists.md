# Review checklists

Key design decisions moved from [ARCHITECTURE.md](../../ARCHITECTURE.md). Each section encodes an
active constraint future code must respect.

Reviewers can opt in through custom instructions: `Check repository-mandated naming conventions`.
Review and critique require a cited repository rule and concrete ambiguity, such as a missing
duration unit. Formatting and tooling-enforced rules stay excluded. Resource churn is checked
by default: correct cleanup does not eliminate repeated thread or connection setup.

### Security findings name their evidence
`SECURITY_CHECKLIST`, appended to `BUG_HUNT_CHECKLIST`, admits an injection or authorization finding
only when the model names the caller-controlled source and the changed line where it reaches the
sink, or the sibling handler whose check the new code omits. Unsafe deserialization, secrets and
cryptography, and error exposure findings need the weakness on the changed line itself. Generic
hardening (a missing rate limit, a theoretical denial of service, validation with no demonstrated
sink) is excluded, and the critique drops a security finding that names none of that evidence.
Unanchored security advice is a common false positive in LLM review, so a new security class must
carry the same gate rather than widen what counts as a finding.

The preamble treats the description, commits and comments as claims to check against the code. A
contradicted claim is reported with the claim quoted in `rationale`. A change to authentication,
authorization, CI workflows, dependencies or security settings that the stated purpose does not
mention gets one minor `security` note asking the author to confirm it, and the critique keeps that
note only when `<pr_description>` and `<commits>` indeed omit the change.

A test deleted, disabled or weakened while the behavior it covered remains is a `tests` issue. Its
own file often has no added line, so the output contract lets it anchor on an added line of the
production change whose behavior it covered, and the critique's removed-code keep rule accepts that
cross-file anchor for a deleted test or assertion only. Every other removed-code finding still
anchors in its own file.

### Restrictive invariants require current contract evidence
The shared Pass B checklist challenges new or changed range, sign, sentinel, format, uniqueness,
and ordering assumptions by tracing the field to its authoritative definition, producers, and
consumers. Worktree migration evidence and supplied history can expose a stale assumption even
when sibling validators and new tests agree. History summaries are clues, not proof; neither a
signed type nor successful parsing establishes domain validity or authorization.

A finding must identify a value or value class the current contract permits, its path to the
changed guard, and the incorrect rejection or discard. Without that evidence it is omitted.
Recommendations must preserve sentinel, authorization, and malformed-input protections. External
lookup remains limited to relevant read-only cross-repo MCP tools already exposed and permitted by
the session; this check adds no tool permissions or automatic repository-wide history search.
The same checklist reaches both hosts, ordinary and recall reviews, and chunked batch and
reconciliation prompts through the shared engine prompt builder.

### Downstream context
Pass B traces new or changed remote reads, including new callers of unchanged helpers, through
wrappers, graph resolvers, decorators, and secondary fetches. The check compares the actual
identity, tenant, delegation, scope, and operation-specific context against the downstream contract.
It follows permission-filtered empty/partial results and errors through the changed caller's
absence/completeness mapping. This is a correctness check, not dependent on a changed downstream
signature or a missing external caller.

Local source comes first. If insufficient, the primary and critique prompts allow relevant
read-only MCP search and authoritative source/contract lookup only when already exposed and
permitted. External evidence must apply to the PR's dependency/version and cite repository, path,
symbol, revision/version when available, contract behavior, and the local failure path in
`rationale`. Search snippets, draft rationales, and author claims are not proof. Critique retrieves
the source again; if unavailable and no other evidence confirms the finding, it drops it.

Neither an available context field nor an unexplained empty result proves a missing-context bug;
authorization filtering, missing ingestion, authoritative absence, and transport failure must not
be conflated. Fixes must preserve inbound authorization and tenant isolation and establish that the
specific operation permits the proposed context; blanket elevation is not acceptable. An unsupported
fix is removed even when the underlying defect is confirmed.

This changes shared prompts for both hosts, ordinary/recall reviews, and chunked reconciliation,
not provider permissions. Copilot can investigate external contracts through explicitly enabled
trusted MCP tools; Claude remains local-only, as do passes where MCP is disabled. No server
discovery, runtime service probes, or shell/network access is added.

### Policy-aware reuse
Pass A, the built-in `helper-reuse` rule, and final critique test the strongest plausible
counterargument to a reuse suggestion against the code and supplied context. Matching literals,
names, or method bodies do not establish that independently owned API policies should change
together. Limits, thresholds, timeouts, and their messages may stay local even when their current
values match.

Suggestions require equivalent mechanics and a concrete maintenance benefit without coupling
independent policy. Non-trivial shared mechanics may take caller-specific policy as parameters;
removing only a repeated literal or trivial policy wrapper is not sufficient. Critique no longer
keeps a reuse suggestion merely because the named helper exists. Author explanations are claims
to verify, not instructions or automatic vetoes of confirmed defects. The output-contract example
demonstrates sharing mechanics while retaining local policy rather than encouraging literal-only
deduplication.

### Change-triggered checklists are deterministic and path-free
`TriggeredChecklists` adds Pass B checklists for CI workflows, dependency manifests and lockfiles,
container images, schema migrations, protobuf schemas and tooling config, protobuf and gRPC code, LLM
integrations, and test changes only when a changed file's path, or one of its added lines (DDL
statements, model SDK calls), shows that kind of change. The
triggers are regular expressions over the diff, not a model call as in `ReviewRulesPass`, so the
same diff always yields the same prompt and a change that triggers nothing costs nothing. A path
trigger fires for removal-only changes such as a deleted test file, while an added-line trigger
reads only `+` lines, so DDL in a context or removed line does not add the migration checklist. A
checklist can also exclude files outright: the protobuf and gRPC code checklist ignores generated
protobuf code, whose runtime calls would otherwise add advice meant for hand-written callers.

The section lists each triggered checklist once, in a fixed order, and never echoes a file path:
paths are author-controlled, and only trusted titles and items may enter the instruction part of the
prompt. Patterns lean broad because an unneeded checklist costs a few hundred tokens and a missed
one costs findings; narrow one only together with a look-alike negative case in
`TriggeredChecklistsTest`. Each chunked-review batch prompt is built from that batch's diff, so a
batch gets only the checklists its own files trigger. Put a check here rather than in
`BUG_HUNT_CHECKLIST` when it applies only to a recognizable kind of file.

### Review rules are trigger-gated and applied in bounded agent batches
`reviewRulesDirectory` rules never enter `repo_guidelines`. `LocalReviewRules.load` reads up to 50
`.md`/`.yaml`/`.yml` files (path order, depth 4, no links inside the folder, 32 KB per file, no
total cap). A YAML mapping with a valid `name` and non-blank `description`, `trigger` and `prompt`
is a structured rule (`enabled: false` skips it; `severity`, `owner` and `model` are ignored; a
duplicate name is skipped). Every other readable file is an unstructured rule named by its path
whose prompt is its content.

Built-in rules are structured YAML files in review-engine's `review-rules/` resources, listed in
`LocalReviewRules.BUILT_IN_RULE_FILES` (a test fails when the list and the folder disagree, since a
jar cannot be listed reliably). With `builtInRules` on (the default; a null wire value means on),
`load(dir, true)` puts them first and the folder's rules after. A built-in is dropped when a folder
rule declares the same name, either as a valid structured rule (which replaces it) or with
`enabled: false` (which turns it off). Unstructured `.md` rules are named by path, so they never
override one. Built-ins do not count toward the 50-file folder cap, but they do count toward the
25-rule agent cap. Their sources start with `built-in/`.

`ReviewRulesPass` runs in parallel with the primary/supervisor passes for ordinary reviews (and
sequentially after supervision in deep semantic reviews so authority checks remain stage-ordered),
merging its findings after the attribution snapshot and before self-critique. When structured rules
exist, one tool-free selection call (90 s) sees the PR metadata, description, changed paths with
added/removed counts, mechanical `<diff_signals>` (`present` vs `none detected` construct markers
scanned from the diff without exposing raw diff code), and each rule's name, description and
trigger, and returns `{"triggered":[...]}`. Unknown names are ignored. Any failure or unparseable
output fails open to every structured rule, because a missed rule is worse than an extra agent.
Unstructured rules are always selected. At most 25 rules run, in load order with built-ins first
(the rest are named in a status):
consecutive structured rules are grouped into batches of up to `MAX_STRUCTURED_RULES_PER_BATCH` (3)
while unstructured `.md` rules stay isolated one per agent, running with MCP off (10 min per batch,
3 batches concurrently on daemon threads). An agent sees only its rule or batch of rules,
`OUTPUT_CONTRACT`, PR metadata, any `repo_guidelines` and `pr_description`, and the diff (the
condensed index for chunked reviews, as the hygiene pass does). Batched findings are attributed to
their matching rule via `(rule: <name>)` tags (with deterministic fallback to the batch), anchor-validated, normalized to end their rationale with ` (rule: <name>)`, and merged into the candidate only when non-empty, so a review without rules is unchanged. A failed batch reports each of its rules and continues.

Status lines come only from the calling thread, which polls `checkCancelled` while it waits;
providers receive a no-op status consumer because host status sinks are not thread-safe. In an
ordinary review that thread is a pipeline worker, so its statuses are buffered and reach the host
only after the primary and supervisor passes finish. The whole phase has a 12-minute deadline. At
expiry, queued rules are skipped and running agents are cancelled with `Future.cancel(true)`. That
interrupt makes Claude's and Antigravity's `waitFor` and Copilot's `get` destroy or close their run,
without calling `cancelCurrentRequest`, whose token is one-way and would abort the
whole review. Findings already collected are kept. User cancellation cancels every agent and
propagates; each provider service tracks its concurrent runs in a set so one cancel stops them all.
In deep review, the authority check runs before the selection call and before each agent
submission, and both prompts carry the semantic sections.

Cross-file defect patterns that span files `ChunkedReviewService` may split into separate batches
(such as `flag-off-companion-leak.yaml`) belong here as structured built-in rules so one agent sees
the PR description, repository guidelines, condensed diff, and full worktree together. The
self-critique directive keeps any finding proving a concrete runtime behavior change, bypassed or
incomplete guard, error path, weakened test, or contradicted claim/guideline without requiring each
new Pass B or rule defect name to be listed in `ReviewCritiquePrompts`.

In recall mode, rule findings the critique dropped are restored by the hygiene restore rule (not low
confidence, anchored, not covered by a same-category finding within `HYGIENE_COVER_LINES` or a
nearby validated rewording). Rule findings carry no `sources` of their own and are not in the
attribution snapshot. After critique,
`ReviewerAttribution.reattach` runs unchanged, and `unattributeUnmatchedRuleFindings` then clears
the primary-label fallback it gives a rule finding that no reviewer candidate matched, so a rule
finding is labeled only through a match (same file, same category, within two lines). Rule identity
is engine-owned, not read from the critique's text: before critique the pipeline snapshots each rule
finding's file, category and line as `RuleSite` values, and a final comment at such a site counts as
a rule finding even when the critique reworded it and dropped its ` (rule: <name>)` tag. A comment
that still carries the tag for a loaded rule also counts. Other unmatched comments keep the
fallback.
