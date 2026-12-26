# PR Pilot Diagrams

Mermaid diagrams for the current system:

- [Architecture](architecture.md) - Host, transport, engine, external-system, and persistence
  boundaries, plus the IntelliJ-assisted review's proofs and lifecycle.
- [PR discovery and review-freshness sequence](pr-discovery-sequence.md) - REST discovery,
  authenticated-user GraphQL enrichment, degraded availability, and notification activation.
- [PR review generation sequence](review-generation-sequence.md) - PR selection and context loading
  through generation, optional supervision, validation, partial results and finding verification.

The diagrams describe stable behavior documented in [`ARCHITECTURE.md`](../ARCHITECTURE.md).
Update them when those boundaries, PR discovery, or the review-generation path change.
