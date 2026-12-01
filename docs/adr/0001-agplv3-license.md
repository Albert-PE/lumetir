# ADR-0001: Adopt GNU AGPLv3 as the Repository License

- **Status:** Accepted
- **Date:** 2026-12-01
- **Scope:** Repository-wide (`LICENSE`, `package.json`, all apps & packages)

---

## Context

Lumetir is an open-source, self-hostable, and multi-user screen-time and active time-management platform. Because Lumetir includes a web dashboard (`apps/web-pwa`) and a central API (`apps/backend`) designed to run as a hosted service as well as locally, a standard license such as MIT, Apache-2.0, or even GPLv3 would allow a third party to fork Lumetir, add proprietary telemetry or monetization features, host it as SaaS over a network, and never share improvements back with the community.

At the same time, Lumetir handles sensitive behavioral telemetry, and users deserve verifiable guarantees that hosted instances running modified versions of Lumetir make their server-side source code available for inspection.

## Decision

Adopt the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** for the entire Lumetir monorepo, stored verbatim in [`LICENSE`](../../LICENSE).

All dependencies across JS/TS (`pnpm`) and Rust (`cargo-deny` in Phase 1+) must be license-compatible with GNU AGPLv3 (e.g., MIT, Apache-2.0, BSD-2/3-Clause, ISC, MPL-2.0, GPLv3/AGPLv3).

## Alternatives Considered

1. **MIT / Apache-2.0 (Permissive):** Maximizes commercial adoption frictionlessly, including closed-source SaaS forks, but provides no reciprocity guarantee and allows hosted deployments to hide privacy-relevant server modifications.
2. **GNU GPLv3:** Requires source disclosure when distributing binaries (such as the Windows Agent), but does not close the network-service ("ASP") loophole for hosted backend/PWA deployments.
3. **Source-Available Licenses (BSL / SSPL):** Not OSI-approved open-source licenses; deter community contributions and complicate Linux/package distribution.

## Consequences

- **Positive:**
  - Guarantees strong copyleft reciprocity for both distributed agents and network-hosted SaaS instances.
  - Gives self-hosters and hosted users transparent auditability of how personal telemetry is processed.
  - Keeps Lumetir strictly OSI-approved Free and Open Source Software.
- **Trade-offs / Mitigations:**
  - Some proprietary enterprises avoid AGPLv3 dependencies; this is acceptable because Lumetir is a standalone end-user/self-hosted application rather than an embeddable library.
  - Automated license compliance (`cargo-deny` for Rust crates and dependency review for npm packages) is integrated into CI to prevent incompatible licenses from entering the tree.
