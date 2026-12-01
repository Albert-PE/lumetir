# Lumetir

**Open-source, cross-platform, multi-user screen-time and active time-management platform.**

Lumetir objectively measures how you spend time across desktop applications, browser domains, and (in Phase 4) mobile devices—giving you focus-block analytics, versioned goals with accumulated extra time, and proactive local usage limits without manual logging or judgmental productivity scores.

Licensed under **GNU AGPLv3** ([`LICENSE`](./LICENSE)).

---

## Guiding Principles

- **Objective measurement without manual friction:** No daily manual session editing, splitting, or moral "productivity scores." Lumetir surfaces factual metrics: actual active time by app and domain, automatic grouping, group-based focus blocks, goal compliance with **Accumulated Extra Time**, and limit overrun analytics.
- **Capture-all by default + non-destructive ignore list:** Foreground activity is captured automatically by default. Adding an app or domain to your ignore list stops future capture on agents and hides historical sessions in reports; removing it restores full history.
- **Optional per-device context:** Groups, goals, usage limits, and ignore-list entries apply across all of your devices by default (`device_id = NULL`), with optional overrides scoped to an individual device (for example, `Work-PC` vs. `Personal-PC` vs. `Android`).
- **Privacy-first and resource-efficient:** Window titles are disabled by default (opt-in), browser tracking captures hostnames only (never paths or query parameters), and native agents target near-0% idle CPU and minimal memory usage.
- **Self-hostable or multi-user:** Designed to run from a single-command Docker Compose stack at $0 or scale horizontally as a stateless multi-user service.

---

## System Architecture

```mermaid
flowchart LR
    EXT["Browser Extension (MV3)"] -->|"HTTP 127.0.0.1 + X-Local-Secret"| WIN["Windows Agent (Rust: 2 Threads + SQLite WAL + One-Shot Timers)"]
    WIN -->|"Native Windows Toast"| USER["User"]
    WIN <-->|"HTTPS Batch Sync (Gzip) + Device Token"| API["Backend API (NestJS + Drizzle ORM)"]
    AND["Android Agent - Phase 4 (Kotlin + Room)"] <-.->|"HTTPS Batch Sync + Device Token"| API
    API <--> DB[("PostgreSQL 16+ (Multi-User + tstzmultirange)")]
    PWA["Web PWA (React + Vite + ECharts)"] <-->|"Same-Origin HTTPS (/api/*) + JWT/HttpOnly Cookie"| PROXY["Nginx / Caddy Reverse Proxy"]
    PROXY <--> API
```

For the full system design, PostgreSQL 16+ ERD, OpenAPI 3.1 contract, Architecture Decision Records, and STRIDE Threat Model, see:

- [Architecture Documentation](./docs/architecture/ARCHITECTURE.md)
- [OpenAPI 3.1 Specification](./docs/architecture/openapi.yaml)
- [Architecture Decision Records (ADRs)](./docs/adr/README.md)
- [STRIDE Threat Model](./docs/security/threat-model.md)

---

## Monorepo Layout

```text
lumetir/
├── apps/
│   ├── backend/              # NestJS + Drizzle ORM API (Phase 1)
│   ├── windows-agent/        # Native Rust Windows foreground/AFK/limit agent (Phase 1)
│   ├── browser-extension/    # Manifest V3 reactive hostname extension (Phase 2)
│   └── web-pwa/              # React + Vite + ECharts + TanStack Query PWA (Phase 2)
├── packages/
│   └── shared-types/         # OpenAPI-generated TypeScript contracts (Phase 1+)
├── data/
│   ├── canonical-apps.json        # Community-maintained canonical apps & aliases catalog
│   └── canonical-apps.schema.json # Strict JSON Schema for catalog validation
├── docs/
│   ├── architecture/         # System architecture, ERD, OpenAPI 3.1 spec
│   ├── adr/                  # Architecture Decision Records
│   └── security/             # STRIDE Threat Model
├── scripts/
│   ├── setup-hooks.mjs       # Cross-platform Lefthook installer
│   └── validate-catalog.mjs  # Ajv + domain/uniqueness catalog validator
├── .github/                  # CI/CD workflows, CodeQL, Dependabot, PR & Issue templates
├── docker-compose.yml        # Local PostgreSQL 16 Alpine development database
└── .env.example              # Documented local environment variable template
```

---

## Local Quickstart

### Prerequisites

- **Node.js** `>= 22.0.0` (see `.node-version`)
- **pnpm** `>= 10.0.0` (managed via `packageManager` in `package.json`)
- **gitleaks** (used by the local `pre-commit` hook to prevent secret leaks)
- **Docker** (Phase 1+, for local PostgreSQL 16 via `docker-compose.yml`)
- **Rust toolchain** (Phase 1+, for `apps/windows-agent`)

### Setup

```bash
# 1. Install workspace dependencies and configure Lefthook git hooks
pnpm install

# 2. Create your local environment file (never commit .env)
cp .env.example .env

# 3. Validate the community app catalog and formatting
pnpm run validate:catalog
pnpm run format:check

# 4. Start the local PostgreSQL 16 database (when Docker is running)
pnpm run db:up
```

### Root Workspace Scripts

| Script                      | Purpose                                                               |
| --------------------------- | --------------------------------------------------------------------- |
| `pnpm run format`           | Format repository files with Prettier                                 |
| `pnpm run format:check`     | Check formatting without modifying files                              |
| `pnpm run validate:catalog` | Validate `data/canonical-apps.json` against schema and domain rules   |
| `pnpm run lint`             | Run `lint` across all JS/TS workspace packages                        |
| `pnpm run typecheck`        | Run `typecheck` across all JS/TS workspace packages                   |
| `pnpm run test`             | Run `test` across all JS/TS workspace packages                        |
| `pnpm run db:up`            | Start local PostgreSQL 16 container in detached mode                  |
| `pnpm run db:down`          | Stop local PostgreSQL 16 container                                    |
| `pnpm run db:logs`          | Tail PostgreSQL container logs                                        |
| `pnpm run agent:fmt`        | Run `cargo fmt --check` for `apps/windows-agent` (Phase 1+)           |
| `pnpm run agent:clippy`     | Run `cargo clippy -- -D warnings` for `apps/windows-agent` (Phase 1+) |
| `pnpm run agent:test`       | Run `cargo test` for `apps/windows-agent` (Phase 1+)                  |

---

## Roadmap

- **Phase 0 (Current):** Monorepo bootstrap, GitFlow (`main` / `develop`), GNU AGPLv3 governance, Lefthook & Commitlint, DevSecOps workflows (`ci-pr` with `ci-gate`, CodeQL, Release, Dependabot), dev PostgreSQL Compose, canonical apps catalog + validator, ADRs, OpenAPI baseline, and STRIDE Threat Model.
- **Phase 1 (Core Desktop Vertical):** NestJS + Drizzle backend (full PostgreSQL 16+ schema, dual-channel auth, idempotent catalog seeding, bidirectional `/api/v1/sync`, `/api/v1/analytics/summary`) + native Rust Windows Agent (Win32 hooks, configurable AFK + foreground WASAPI audio detection, one-shot limit timers + Windows Toast notifications, SQLite WAL persistence, DPAPI token storage).
- **Phase 2 (Browser + Dashboard MVP):** Local `127.0.0.1` IPC server in Rust + reactive Manifest V3 browser extension + React/Vite/ECharts PWA with all 4 core views (Overview, Rhythm & Focus, Goals & Limits Insights, Management & Settings).
- **Phase 3 (Multi-User & Self-Hosting Release):** Guided device pairing & onboarding, hardened `docker-compose.prod.yml` (Nginx/Caddy same-origin reverse proxy), backup/restore documentation, and community contribution polish.
- **Phase 4 (Android Agent):** Kotlin + Room + WorkManager agent using `UsageStatsManager.queryEvents()` against the same `/api/v1/sync` API, plus multi-device range aggregation via PostgreSQL `tstzmultirange`.

---

## Contributing & Security

- Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md) before opening a pull request—especially for GitFlow branching, Conventional Commits, and adding applications to `data/canonical-apps.json`.
- Participation in this project is governed by our [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).
- To report a security vulnerability privately, follow [`SECURITY.md`](./SECURITY.md).

---

## License

Lumetir is free software licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)**. See [`LICENSE`](./LICENSE) for the full text.
