# Lumetir System Architecture

> Authoritative architectural reference covering all seven foundational blocks of Lumetir—from monorepo DevSecOps and PostgreSQL 16+ schema design to the NestJS backend, native Rust Windows Agent, Manifest V3 browser extension, React PWA, and self-hosting infrastructure.

---

## 1. Product Vision & Guiding Principles

- **Purpose:** Open-source (**GNU AGPLv3**), cross-platform, multi-user platform for **objective screen-time measurement and active time management**. Initial releases focus on desktop (**Windows + Browser**), while the data model and sync protocol are engineered from day one for **Android (Kotlin)** in Phase 4 and horizontal scaling from single-user self-hosting to multi-user cloud deployments.
- **Objective measurement without manual friction:** No daily manual session editing, splitting, or moralizing "productivity scores." Lumetir presents objective facts: real foreground duration per app and domain, automatic grouping, group-based focus blocks, goal compliance with **Accumulated Extra Time**, and limit overrun analytics.
- **Capture-all by default + non-destructive ignore list:** All foreground activity is captured by default. Adding an application or domain to `user_ignored_identifiers` stops future capture on agents and hides historical sessions in analytics via `NOT EXISTS`; removing it restores historical visibility without data loss.
- **Optional per-device context (`device_id` nullable):** Groups overrides, goals, usage limits, and ignore-list rules apply across all of a user's devices by default (`device_id = NULL`), with optional per-device scoping (for example, `Work-PC`, `Personal-PC`, or `Android`).
- **Privacy by default & near-zero idle overhead:** `window_title` capture is disabled by default (`opt-in`), browser tracking collects clean hostnames only, and native agents are designed for ~0% idle CPU and `< 10 MB` RAM.

---

## 2. System Context & Container Diagram (C4)

```mermaid
flowchart LR
    EXT["Browser Extension (MV3)<br/>tabs + storage + 127.0.0.1 only"] -->|"HTTP 127.0.0.1 + X-Local-Secret"| WIN["Windows Agent (Rust)<br/>2 Threads + SQLite WAL + One-Shot Timers"]
    WIN -->|"Native Windows Toast"| USER["User"]
    WIN <-->|"HTTPS Batch Sync (Gzip) + Device Token"| API["Backend API<br/>NestJS + Drizzle ORM"]
    AND["Android Agent - Phase 4<br/>Kotlin + Room + WorkManager"] <-.->|"HTTPS Batch Sync + Device Token"| API
    API <--> DB[("PostgreSQL 16+<br/>Multi-User + tstzmultirange")]
    PWA["Web PWA<br/>React + Vite + ECharts + TanStack Query"] <-->|"Same-Origin HTTPS (/api/*)<br/>In-Memory JWT + HttpOnly Cookie"| PROXY["Nginx / Caddy Reverse Proxy"]
    PROXY <--> API
```

---

## 3. Block 1 — Repository, GitFlow, SDLC & DevSecOps Pipeline

### 3.1 Monorepo Structure & Cross-Platform Tooling

- **JS/TS Workspaces (`pnpm`):** `apps/backend`, `apps/web-pwa`, `apps/browser-extension`, `packages/shared-types`.
- **Native Rust Crate:** `apps/windows-agent` with dedicated `Cargo.toml` / `Cargo.lock`, coordinated via root cross-platform `pnpm` scripts (no `Makefile` dependency on Windows).
- **Open-Source Governance:** Verbatim GNU AGPLv3 `LICENSE`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, and community-maintained `data/canonical-apps.json` validated against `data/canonical-apps.schema.json`.
- **Local Git Hooks (`lefthook`):**
  - `pre-commit` (parallel): Prettier check on staged files, canonical catalog validation on `data/canonical-apps*.json`, `cargo fmt --check` on Rust files, and `gitleaks protect --staged --redact --verbose`.
  - `commit-msg`: `commitlint` enforcing Conventional Commits with strict monorepo scopes.

### 3.2 GitFlow Branching Strategy

- **`main`:** Stable production releases only. Protected against direct pushes. Integrates `release/*` and `hotfix/*` via **Merge Commit** (never squash, preserving common ancestry with `develop`), producing SemVer tags (`vX.Y.Z`) and GitHub Releases.
- **`develop`:** Continuous integration branch. Protected against direct pushes. Integrates `feat/*`, `fix/*`, `docs/*`, `security/*`, etc. via **Squash & Merge** gated by a single required status check: `ci-gate`.

### 3.3 DevSecOps Pipelines (`.github/workflows/`)

- **`ci-pr.yml`:** Triggers on every pull request targeting `develop` or `main` (without `paths:` on the workflow trigger so `ci-gate` always reports). Always runs `commit-lint`, `secret-scan` (`gitleaks`), and `format-check`. Uses `dorny/paths-filter@v3` for targeted jobs (`validate-catalog`, `backend`, `web-pwa`, `browser-extension`, `windows-agent` on `windows-latest` with `cargo fmt`, `clippy -D warnings`, `cargo test`, `cargo-audit`, `cargo-deny`, and `docker-security` with Trivy `HIGH,CRITICAL` and `ignore-unfixed: true`). Consolidates all results into `ci-gate`.
- **`codeql.yml`:** Runs on pushes/PRs to `main` and `develop` plus a weekly schedule. Dynamically detects active languages (`javascript-typescript` on `ubuntu-latest`, `rust` on `windows-latest`, with `java-kotlin` planned for Phase 4).
- **`release.yml`:** Triggered by `v*.*.*` SemVer tags. Builds the `windows-agent` release binary and `browser-extension` zip archive when scaffolded, generates `SHA256SUMS.txt`, and publishes a GitHub Release with generated release notes.
- **`dependabot.yml`:** Weekly grouped updates targeting `develop` for `npm`, `docker`, and `github-actions` (plus `cargo` enabled in Phase 1).

---

## 4. Block 2 — PostgreSQL 16+ Data Model & Aggregation Engine

### 4.1 Schema Design Decisions

- **Primary Keys:** `UUID` generated as **UUIDv7** in application code for time-ordered B-tree index locality and reduced page fragmentation.
- **Flexible Enumerations:** `TEXT + CHECK (...)` constraints instead of rigid PostgreSQL `ENUM` types so values evolve cleanly without invasive type migrations.
- **Identity vs. Preferences Separation:**
  - `users`: strictly identity and credentials (`id`, `email` UNIQUE, `password_hash`, `created_at`, `updated_at`).
  - `user_settings` (1:1 with `users`, `user_id` PK/FK): strongly typed preference columns with `CHECK` constraints (`timezone` IANA string, `week_start_day`, `capture_window_titles` default `false`, `afk_threshold_sec` default `300` constrained to `60..3600`, `focus_min_block_sec` default `1500`, `focus_grace_sec` default `60`, `config_version` monotonically incremented integer).
  - `devices`: registered devices (`id`, `user_id`, `name`, `platform`, `api_token_hash`, nullable `afk_threshold_sec` per-device override, `revoked_at`, `last_sync_at`, `created_at`).
- **Real Referential Integrity via Arc Pattern (Explicit Nullable FKs):**
  - `app_groups`: `id`, nullable `user_id` (`NULL` = global catalog group), `name`, `slug`, `color`, `is_focusable` (`BOOLEAN` default `false`).
  - `canonical_apps`: `id`, `slug` UNIQUE, `name`, `default_group_id` FK, `icon_slug`.
  - `app_aliases`: `id`, `canonical_app_id` FK, `source_type` (`desktop_app | web_domain | android_app`), `raw_identifier`, `UNIQUE (source_type, raw_identifier)`.
  - `user_app_group_overrides`, `goals`, and `usage_limits` avoid polymorphic untyped FKs. Instead, they use **explicit nullable target columns** (`canonical_app_id`, `app_group_id` where applicable, or `raw_source_type + raw_identifier`) enforced by a `CHECK` constraint requiring **exactly one target**, plus a nullable `device_id` FK and PostgreSQL 15+ **`UNIQUE NULLS NOT DISTINCT`** constraints to prevent duplicate global (`device_id IS NULL`) rules.
  - `user_ignored_identifiers`: `id`, `user_id`, nullable `device_id`, `source_type`, `raw_identifier`, `created_at`, with `UNIQUE NULLS NOT DISTINCT (user_id, device_id, source_type, raw_identifier)`. Applied non-destructively in analytics queries via `NOT EXISTS`.
- **Telemetry & Alert Events:**
  - `activity_sessions`: `id`, `user_id`, `device_id`, `client_session_id` (UUID), nullable `canonical_app_id`, `source_type`, `raw_identifier`, nullable `window_title`, `started_at` (`TIMESTAMPTZ`), `ended_at` (`TIMESTAMPTZ`), `duration_sec` (`INTEGER GENERATED ALWAYS AS (EXTRACT(EPOCH FROM (ended_at - started_at))::INTEGER) STORED`). Constraints: `CHECK (ended_at > started_at)`, `UNIQUE (device_id, client_session_id)`. Indexes: `(user_id, started_at)` and `(user_id, canonical_app_id, started_at)`.
  - `limit_alert_events`: `id`, `user_id`, `device_id`, `limit_id`, `client_event_id` (UUID), `event_type` (`threshold_reached | reminder_fired`), `triggered_at` (`TIMESTAMPTZ`), `accumulated_sec` (`INTEGER`). Constraint: `UNIQUE (device_id, client_event_id)`.

### 4.2 Entity-Relationship Diagram (PostgreSQL 16+)

```mermaid
erDiagram
    users ||--|| user_settings : "has preferences"
    users ||--o{ devices : "registers"
    users ||--o{ app_groups : "defines custom"
    users ||--o{ user_app_group_overrides : "overrides group"
    users ||--o{ goals : "sets"
    users ||--o{ usage_limits : "configures"
    users ||--o{ user_ignored_identifiers : "ignores"
    users ||--o{ activity_sessions : "owns"
    users ||--o{ limit_alert_events : "receives"

    app_groups ||--o{ canonical_apps : "default group"
    canonical_apps ||--o{ app_aliases : "mapped by"
    canonical_apps ||--o{ activity_sessions : "resolves"

    devices ||--o{ activity_sessions : "emits"
    devices ||--o{ limit_alert_events : "triggers"
    devices ||--o{ user_app_group_overrides : "optional scope"
    devices ||--o{ goals : "optional scope"
    devices ||--o{ usage_limits : "optional scope"
    devices ||--o{ user_ignored_identifiers : "optional scope"

    app_groups ||--o{ user_app_group_overrides : "target group"
    canonical_apps ||--o{ user_app_group_overrides : "optional arc target"

    app_groups ||--o{ goals : "optional arc target"
    canonical_apps ||--o{ goals : "optional arc target"

    app_groups ||--o{ usage_limits : "optional arc target"
    canonical_apps ||--o{ usage_limits : "optional arc target"
    usage_limits ||--o{ limit_alert_events : "records"

    users {
        uuid id PK "UUIDv7"
        text email UK
        text password_hash "Argon2id"
        timestamptz created_at
        timestamptz updated_at
    }

    user_settings {
        uuid user_id PK,FK
        text timezone "IANA timezone"
        smallint week_start_day "0..6"
        boolean capture_window_titles "default false"
        integer afk_threshold_sec "default 300 CHECK 60..3600"
        integer focus_min_block_sec "default 1500"
        integer focus_grace_sec "default 60"
        integer config_version "monotonic"
    }

    devices {
        uuid id PK "UUIDv7"
        uuid user_id FK
        text name
        text platform "CHECK windows|android|linux|macos"
        text api_token_hash "SHA-256 hex"
        integer afk_threshold_sec "nullable override"
        timestamptz revoked_at "nullable"
        timestamptz last_sync_at "nullable"
        timestamptz created_at
    }

    app_groups {
        uuid id PK "UUIDv7"
        uuid user_id FK "nullable: NULL = global"
        text name
        text slug
        text color "#RRGGBB"
        boolean is_focusable "default false"
    }

    canonical_apps {
        uuid id PK "UUIDv7"
        text slug UK
        text name
        uuid default_group_id FK
        text icon_slug
    }

    app_aliases {
        uuid id PK "UUIDv7"
        uuid canonical_app_id FK
        text source_type "CHECK desktop_app|web_domain|android_app"
        text raw_identifier "UK with source_type"
    }

    user_app_group_overrides {
        uuid id PK "UUIDv7"
        uuid user_id FK
        uuid device_id FK "nullable"
        uuid canonical_app_id FK "Arc target A"
        text raw_source_type "Arc target B"
        text raw_identifier "Arc target B"
        uuid app_group_id FK
    }

    goals {
        uuid id PK "UUIDv7"
        uuid user_id FK
        uuid device_id FK "nullable"
        uuid goal_series_id "versioned series UUID"
        uuid canonical_app_id FK "Arc target A"
        uuid app_group_id FK "Arc target B"
        text raw_source_type "Arc target C"
        text raw_identifier "Arc target C"
        text period_type "CHECK daily|weekly|monthly"
        integer target_sec "CHECK > 0"
        date effective_from
        date effective_to "nullable"
    }

    usage_limits {
        uuid id PK "UUIDv7"
        uuid user_id FK
        uuid device_id FK "nullable"
        uuid canonical_app_id FK "Arc target A"
        uuid app_group_id FK "Arc target B"
        text raw_source_type "Arc target C"
        text raw_identifier "Arc target C"
        integer daily_limit_sec "CHECK > 0"
        integer reminder_interval_sec "nullable"
        boolean enabled "default true"
    }

    user_ignored_identifiers {
        uuid id PK "UUIDv7"
        uuid user_id FK
        uuid device_id FK "nullable"
        text source_type "CHECK desktop_app|web_domain|android_app"
        text raw_identifier
        timestamptz created_at
    }

    activity_sessions {
        uuid id PK "UUIDv7"
        uuid user_id FK
        uuid device_id FK
        uuid client_session_id "UK with device_id"
        uuid canonical_app_id FK "nullable"
        text source_type "CHECK desktop_app|web_domain|android_app"
        text raw_identifier
        text window_title "nullable opt-in"
        timestamptz started_at
        timestamptz ended_at "CHECK > started_at"
        integer duration_sec "GENERATED ALWAYS STORED"
    }

    limit_alert_events {
        uuid id PK "UUIDv7"
        uuid user_id FK
        uuid device_id FK
        uuid limit_id FK
        uuid client_event_id "UK with device_id"
        text event_type "CHECK threshold_reached|reminder_fired"
        timestamptz triggered_at
        integer accumulated_sec
    }
```

### 4.3 Aggregation, Midnight Clipping, Versioned Goals & Group Focus

1. **UTC storage & midnight clipping:** Agents always persist and sync timestamps in UTC without splitting sessions at local midnight. When querying a local day `[day_start, day_end)` derived from `user_settings.timezone`, PostgreSQL clips intervals using `tstzrange(started_at, ended_at) * tstzrange(day_start, day_end)`. Because agents split continuous sessions every 60 minutes, queries restrict the scan with `started_at >= day_start - INTERVAL '2 hours' AND started_at < day_end`, preserving index-only B-tree efficiency on `(user_id, started_at)`.
2. **Multi-device deduplicated totals:** Combined cross-device totals use PostgreSQL `range_agg(tstzrange(...))` (`tstzmultirange`), computing the exact union of active intervals so simultaneous PC and mobile usage is never double-counted.
3. **Versioned goals & Accumulated Extra Time:** Editing a goal closes the active row (`effective_to = yesterday`) and inserts a new row sharing the same `goal_series_id` with `effective_from = today`, keeping historical goal evaluations accurate. Daily goals are evaluated **strictly per day**; weekly and monthly goals are evaluated cumulatively across the period. The overflow stack (`GREATEST(0, actual_sec - target_sec)`) resets visually each week while retaining monthly historical accumulation per app or group.
4. **Group-based focus blocks & context switching:** Computed in a **pure NestJS domain service** over the range's chronologically ordered sessions (`< 1 ms` in memory):
   - Only groups marked `is_focusable = true` qualify for focus blocks.
   - Switching between different applications within the same focusable group (for example, `VS Code` -> `Windows Terminal` -> `github.com`) preserves the continuous focus block.
   - Brief excursions shorter than `user_settings.focus_grace_sec` (default `60 s`) do not break an active focus block.
   - Blocks meeting or exceeding `user_settings.focus_min_block_sec` (default `1500 s` / 25 min) are counted as focus blocks; sustained jumps across distinct groups increment context-switching fragmentation metrics.

---

## 5. Block 3 — Backend API (NestJS + Drizzle ORM)

### 5.1 Screaming Architecture Modules

`apps/backend/src/` is organized by domain capability rather than technical layer:

- `auth/` — Registration, Argon2id password verification, short-lived JWT issuance, rotating `HttpOnly` refresh cookies, `JwtAuthGuard`.
- `devices/` — Device registration, one-time Device API Token generation (`SHA-256` persistence, `timingSafeEqual` verification), revocation, `DeviceTokenGuard`.
- `catalog/` — Idempotent startup seeding from `data/canonical-apps.json`, alias resolution (`(source_type, raw_identifier)` -> `canonical_app_id`).
- `ingestion/` — Bidirectional `POST /api/v1/sync`, batch validation (up to 500 sessions per request), idempotent UUID upserts (`ON CONFLICT DO NOTHING / DO UPDATE`), server-side stripping of `window_title` when `capture_window_titles = false`, config snapshot delivery, and `other_devices_today_usage` calculation.
- `rules/` — CRUD for user `app_groups`, `user_app_group_overrides`, versioned `goals`, `usage_limits`, `user_ignored_identifiers`, and `user_settings` (incrementing `config_version` on rule mutations).
- `analytics/` — PostgreSQL `tstzrange` / `tstzmultirange` queries for `/summary`, `/rhythm`, and `/goals-limits`, plus the pure domain service for group-based focus blocks and context switching.

### 5.2 Data Access & Security Controls

- **Drizzle ORM:** SQL-first TypeScript query builder with auditable plain SQL migrations, native support for PostgreSQL range operators, and high-throughput bulk upserts.
- **Security baseline:** `helmet`, strict DTO validation (`class-validator` / `zod`), env-configured CORS, `@nestjs/throttler` rate limiting, and **Pino** structured JSON logging with mandatory automatic redaction for `authorization`, `cookie`, `password`, `token`, and `window_title`.
- **OpenAPI 3.1 Contract:** Maintained in [`docs/architecture/openapi.yaml`](./openapi.yaml) and served dynamically via Swagger/OpenAPI at `/api/docs` in development, driving `openapi-typescript` code generation in `packages/shared-types`.

---

## 6. Block 4 — Native Windows Agent (Rust)

### 6.1 Two-Thread Architecture (~0% Idle CPU, < 10 MB RAM)

1. **Native Win32 Thread (`GetMessageW` event loop):**
   - `SetWinEventHook` listening to `EVENT_SYSTEM_FOREGROUND` (resolving real UWP/Microsoft Store child processes behind `ApplicationFrameHost.exe`).
   - Session and power lifecycle listeners: `WTSRegisterSessionNotification` (lock/unlock), `WM_POWERBROADCAST` (sleep/resume), and `WM_QUERYENDSESSION` (graceful shutdown flush).
   - Minimalist **System Tray** menu: live connection/sync status, pause/resume tracking, copy `X-Local-Secret` for browser extension pairing, open Web PWA dashboard, exit.
2. **Single-Threaded Async Runtime (`tokio` `current_thread`):**
   - **Session Manager:** Merges foreground desktop process events with browser domain updates, enforces local `ignore_list`, and splits continuous sessions into 60-minute chunks.
   - **Adaptive AFK Watchdog:** Uses `GetLastInputInfo` with the synced `afk_threshold_sec` (per-device override or user default). Before marking the user AFK, checks **WASAPI** audio session state **exclusively for the foreground PID** (so watching a fullscreen video is not misclassified as AFK, while background music does not keep an idle screen active). When AFK triggers, rewinds `ended_at` to the true last-input timestamp.
   - **One-Shot Limit Engine:** Computes exact remaining seconds for active `usage_limits` (accounting for `other_devices_today_usage` from the backend) and arms a single `tokio::time::sleep` one-shot timer rather than polling every second. Fires native **Windows Toast Notifications** on `threshold_reached` and optional `reminder_fired` intervals, recording `limit_alert_events`.
   - **Local IPC Micro-Server:** Binds strictly to `127.0.0.1` and authenticates browser extension payloads with `X-Local-Secret`.
   - **Batch Sync Worker:** Gzip-compressed HTTPS POSTs to `/api/v1/sync` with exponential backoff and clean offline queuing.

### 6.2 Local Persistence & Credential Hardening

- **SQLite WAL (`rusqlite`):** Stored under `%LOCALAPPDATA%\Lumetir\agent.db`. Checkpoints the currently active session every 60 seconds to minimize data loss during sudden power loss.
- **Machine Configuration:** Local `config.toml` holds backend URL, local IPC port, and autostart preference (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` without administrator privileges).
- **Credential Storage:** The Device API Token is encrypted via **Windows Credential Manager / DPAPI** and is never written to `config.toml` or SQLite in plaintext.

---

## 7. Block 5 — Browser Extension (Manifest V3)

- **Least-Privilege Permissions:** Requests only `tabs`, `storage`, and `host_permissions` limited strictly to `http://127.0.0.1/*`. Zero `<all_urls>` permissions and zero content scripts (`0 KB` memory overhead per open tab).
- **100% Event-Driven Reactive Service Worker:** Listens to `tabs.onActivated`, `tabs.onUpdated` (emitting only when the extracted hostname changes), and `windows.onFocusChanged` (emitting `browser_unfocused` on `WINDOW_ID_NONE`). Ephemeral state survives MV3 service-worker suspension via `chrome.storage.session` / `chrome.storage.local`.
- **Privacy at Source:** Parses URLs locally to emit only clean lowercase hostnames (preserving `localhost`), maps internal schemes (`chrome://`, `edge://`, `about:`, `file://`) to `domain: null`, and ignores incognito/private tabs by default (opt-in toggle in popup).
- **Multi-Browser Disambiguation:** Built via Vite for Chrome, Brave, Edge, and Firefox. Sends `{ browser, domain, incognito, timestamp }` with `X-Local-Secret` so the Windows Agent only fuses domain events matching the currently foreground browser process (preventing dual-monitor cross-talk). Silently drops requests when the agent is not running.
- **MVP Scope & Future Backlog:** MVP tracks active foreground focus only. Future backlog adds a separate `background_media` metric ("background audio time" via `tab.audible`).

---

## 8. Block 6 — Web PWA Dashboard (React + TypeScript + Vite)

- **Frontend Stack:** React, TypeScript, Vite (code-split lazy-loaded routes), **TanStack Query** for server state, **Tailwind CSS + shadcn/ui (Radix)** for accessible components, **Apache ECharts** (Apache-2.0, hardware-accelerated Canvas for Timelines and Heatmaps), and **`vite-plugin-pwa`** (Workbox).
- **Modular Structure:** `app/`, `features/{auth,overview,rhythm,insights,settings}/`, and `shared/`, consuming strictly typed API contracts generated from `docs/architecture/openapi.yaml` via `openapi-typescript` inside `packages/shared-types`.
- **4 MVP Views:**
  1. **Overview ("Today" / Selected Range):** Total active time (deduplicated across devices), top apps/domains, group breakdown, quick goal/limit progress.
  2. **Rhythm & Focus:** Daily timeline, group-based focus blocks, context-switching fragmentation, and hourly activity heatmap.
  3. **Goals & Limits Insights:** Daily/weekly/monthly goal streaks, weekly-reset overflow stack & monthly **Accumulated Extra Time**, and limit overrun / reminder history.
  4. **Management & Settings:** Custom groups (`is_focusable`), app group overrides, versioned goals, usage limits, non-destructive ignore list, device pairing/revocation, and user settings (`timezone`, `afk_threshold_sec`, `capture_window_titles`).
- **UX & Auth Hardening:** Global date range and device filters synced to URL search params (`?range=&device=`), responsive desktop sidebar + mobile bottom navigation, guided onboarding to pair the first device, and short-lived JWT `access_token` held **exclusively in JS memory** (never `localStorage`), silently refreshed via `HttpOnly` cookie.

---

## 9. Block 7 — Infrastructure & Self-Hosting

- **Development (`docker-compose.yml`):** Runs pinned `postgres:16.16-alpine` bound strictly to `127.0.0.1` with persistent volume `lumetir_pgdata` and `pg_isready` healthcheck; application services run natively on the host for instant hot-reload.
- **Production Self-Hosting (`docker-compose.prod.yml`, Phase 3):** Single-command stack with three services:
  1. `postgres` — Pinned PostgreSQL 16 Alpine on an internal Docker network (port `5432` never published on the host).
  2. `backend` — Multi-stage Node LTS Alpine image running as unprivileged `node` user; runs Drizzle migrations + idempotent catalog seed on startup and exposes `/api/v1/health`.
  3. `web` — Multi-stage unprivileged Nginx (or optional Caddy profile for automatic Let's Encrypt HTTPS) serving the built PWA static bundle and reverse-proxying `/api/*` under the **same origin** so `HttpOnly` refresh cookies work without cross-site cookie exceptions.
- **CVDS Hardening:** Version-pinned container tags (never `:latest`), strict `.dockerignore`, explicit `HEALTHCHECK` definitions, `${VAR:?required}` variable guards in production Compose, fail-fast Zod environment validation at NestJS boot, and `pg_dump` backup/restore instructions in `docs/guides/self-hosting.md` (Phase 3).
- **Scaling Path:** Runs at $0 locally or on a home server (exposed privately to Android via Tailscale or Cloudflare Tunnel in Phase 4) and scales cleanly to a multi-user cloud VPS without code changes because NestJS remains 100% stateless.

---

## 10. Delivery Roadmap (Vertical Slices)

| Phase       | Scope                                                                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Phase 0** | Monorepo bootstrap, GitFlow, GNU AGPLv3 governance, Lefthook/Commitlint/Gitleaks, DevSecOps CI/CodeQL/Release/Dependabot, dev Postgres, canonical catalog + validator, OpenAPI baseline, 4 ADRs, STRIDE Threat Model.                      |
| **Phase 1** | Core Desktop Vertical: NestJS + Drizzle full schema, dual-channel auth, catalog seed, `/api/v1/sync`, `/api/v1/analytics/summary` + Rust Windows Agent (Win32 hooks, AFK + foreground WASAPI, one-shot timers + Toast, SQLite WAL, DPAPI). |
| **Phase 2** | Browser + Dashboard MVP: Rust `127.0.0.1` IPC server + reactive MV3 extension + React/Vite/ECharts PWA with all 4 views.                                                                                                                   |
| **Phase 3** | Multi-User & Self-Hosting Release: Guided onboarding/device pairing, hardened `docker-compose.prod.yml`, self-hosting & backup guide.                                                                                                      |
| **Phase 4** | Android Agent (Kotlin): `UsageStatsManager.queryEvents()`, Room offline store, `WorkManager` sync, mobile limit notifications over the same API.                                                                                           |
