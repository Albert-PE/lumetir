# Lumetir STRIDE Threat Model

> Security and privacy threat analysis covering all components, data flows, and trust boundaries of Lumetir. Updated as phases progress from Phase 0 through Phase 4.

---

## 1. Security & Privacy Objectives

1. **Confidentiality of Behavioral Telemetry:** Application history, web domains, schedules, and opt-in window titles reveal sensitive personal and workplace habits. Unauthorized disclosure (cross-tenant access, leaked logs, browser snooping, or compromised local storage) is treated as a high-severity incident.
2. **Data Integrity & Attribution:** Activity sessions and limit alert events must belong strictly to the authenticated user and registered device, resisting spoofing, replay inflation, and local tampering.
3. **Least-Privilege Collection:** Agents and extensions collect only the minimum metadata required (no keystrokes, no screenshots, no URL paths/queries, no `<all_urls>`, `window_title` opt-in only).
4. **Resilient Availability:** Local offline operation must continue safely without crashing or exhausting disk/CPU, and backend APIs must resist brute-force and batch-flood abuse.

---

## 2. Data-Flow & Trust-Boundary Diagram

```mermaid
flowchart TB
    subgraph TB1["Trust Boundary 1: User Workstation (Windows)"]
        EXT["Browser Extension (MV3)<br/>Untrusted Web Tabs Isolated"]
        WIN["Windows Agent (Rust)<br/>User-Level Process"]
        SQLITE[("SQLite WAL<br/>%LOCALAPPDATA%")]
        DPAPI[("Windows Credential Manager / DPAPI<br/>Device API Token")]
        EXT -->|"HTTP 127.0.0.1<br/>X-Local-Secret<br/>{browser, domain, incognito, ts}"| WIN
        WIN <--> SQLITE
        WIN <--> DPAPI
    end

    subgraph TB2["Trust Boundary 2: Browser Session (Web PWA)"]
        PWA["Web PWA (React SPA)<br/>In-Memory JWT + HttpOnly Cookie"]
    end

    subgraph TB3["Trust Boundary 3: Server / Self-Hosted Infrastructure"]
        PROXY["Nginx / Caddy Reverse Proxy<br/>TLS Termination + Same-Origin /api/*"]
        API["NestJS Backend API<br/>Argon2id + JWT + DeviceTokenGuard + Pino Redaction"]
        PG[("PostgreSQL 16+<br/>Internal Network Only")]
        PROXY -->|"Internal HTTP"| API
        API <--> PG
    end

    WIN -->|"HTTPS TLS 1.2+<br/>POST /api/v1/sync (Gzip)<br/>Bearer Device Token"| PROXY
    PWA <-->|"HTTPS Same-Origin<br/>/api/v1/* + HttpOnly Cookie"| PROXY
```

---

## 3. Critical Assets Inventory

| Asset                                          | Sensitivity | Storage / Transit Location                                                      |
| ---------------------------------------------- | ----------- | ------------------------------------------------------------------------------- |
| User credentials (`password_hash`)             | Critical    | PostgreSQL (`Argon2id`), HTTPS login/register body                              |
| JWT signing keys & refresh tokens              | Critical    | Backend env secrets, `HttpOnly` cookie, in-memory PWA variable                  |
| Device API Tokens                              | Critical    | Windows Credential Manager / DPAPI (client), PostgreSQL `SHA-256` hash (server) |
| Local IPC shared secret (`X-Local-Secret`)     | High        | Windows Agent runtime/storage, browser extension `chrome.storage.local`         |
| Activity sessions & web domains                | High        | Local SQLite WAL, HTTPS `/api/v1/sync`, PostgreSQL `activity_sessions`          |
| Opt-in `window_title` values                   | High        | Nullable field only when `capture_window_titles = true`; never logged           |
| Rules (`goals`, `usage_limits`, `ignore_list`) | Medium      | PostgreSQL, cached in agent memory/SQLite via `config_snapshot`                 |

---

## 4. Component-by-Component STRIDE Analysis

### 4.1 Windows Agent (`apps/windows-agent`, Rust)

| STRIDE                     | Threat Scenario                                                                         | Concrete Mitigations                                                                                                                                                                   | Target Phase |
| -------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **Spoofing**               | Malicious local process impersonates the agent or steals the Device API Token from disk | Store Device API Token strictly in **Windows Credential Manager / DPAPI** (never plaintext `config.toml` or SQLite); run as unprivileged user via `HKCU\...\Run`.                      | Phase 1      |
| **Tampering**              | Corrupt or partial writes to local queue during power loss or local disk edit           | SQLite in **WAL mode** with transactional writes and 60s active-session checkpoints; server validates `ended_at > started_at`, max batch size, and timestamps on ingestion.            | Phase 1      |
| **Repudiation**            | Disputed or duplicated limit alerts / sessions across retries                           | Client-generated UUIDs (`client_session_id`, `client_event_id`) persisted alongside `device_id` with PostgreSQL `UNIQUE` constraints.                                                  | Phase 1      |
| **Information Disclosure** | Unintended capture of sensitive window titles or ignored apps                           | `capture_window_titles` defaults to `false`; local `ignore_list` prevents capturing ignored apps/domains before writing to SQLite; Rust logs omit window titles and tokens.            | Phase 1      |
| **Denial of Service**      | Agent consumes high CPU/RAM or floods disk when offline for weeks                       | Event-driven Win32 hooks (`SetWinEventHook`), single-threaded `tokio`, one-shot limit timers (~0% idle CPU, `< 10 MB` RAM), bounded SQLite queue retention / exponential sync backoff. | Phase 1      |
| **Elevation of Privilege** | Privilege escalation via installer or service hooks                                     | Zero admin privileges required; no kernel drivers, no global DLL injection, standard user-mode Win32 APIs (`GetLastInputInfo`, `WASAPI`, `HKCU\...\Run`).                              | Phase 1      |

### 4.2 Local IPC Endpoint (`127.0.0.1` HTTP Server)

| STRIDE                     | Threat Scenario                                                                                                                             | Concrete Mitigations                                                                                                                                                                                                                                                                                                          | Target Phase |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **Spoofing**               | Malicious website in a browser tab sends cross-origin `fetch("http://127.0.0.1:...")` (CSRF) or DNS rebinding attack to inject fake domains | Require per-installation high-entropy `X-Local-Secret` header verified in constant time; validate `Host` header strictly against `127.0.0.1:<port>`; reject browser `Origin` headers other than allowed extension origins (`chrome-extension://`, `moz-extension://`); bind socket strictly to `127.0.0.1` (never `0.0.0.0`). | Phase 2      |
| **Tampering**              | Oversized or malformed JSON payloads sent to local port                                                                                     | Strict body size cap (e.g., `4 KB`), strict schema validation on `{ browser, domain, incognito, timestamp }`, hostname sanitization.                                                                                                                                                                                          | Phase 2      |
| **Information Disclosure** | Remote LAN device probing agent port                                                                                                        | Loopback-only bind (`127.0.0.1`); endpoint accepts write-only domain notifications and exposes no telemetry read routes.                                                                                                                                                                                                      | Phase 2      |
| **Denial of Service**      | Rapid request flood against local micro-server                                                                                              | Lightweight per-connection timeout, body limit, and rate limiting in `tokio` server; never blocks the Win32 `GetMessageW` thread.                                                                                                                                                                                             | Phase 2      |

### 4.3 Browser Extension (`apps/browser-extension`, Manifest V3)

| STRIDE                                    | Threat Scenario                                                                                              | Concrete Mitigations                                                                                                                                                                                         | Target Phase |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| **Information Disclosure**                | Full URLs containing OAuth tokens, document IDs, search queries, or incognito browsing leak to agent/backend | Extract **hostname only** locally (strip scheme, path, query, fragment); convert `chrome://`, `edge://`, `about:`, `file://` to `null`; ignore incognito tabs by default (explicit opt-in toggle).           | Phase 2      |
| **Elevation of Privilege / Supply Chain** | Compromised extension abuses broad browser permissions to read page DOM or cookies                           | Request minimal MV3 permissions (`tabs`, `storage`, `host_permissions: ["http://127.0.0.1/*"]`); **zero `<all_urls>`** and **zero content scripts**; lockfile-enforced builds + `pnpm audit` + CodeQL in CI. | Phase 0 / 2  |
| **Tampering**                             | Dual-monitor race condition mixes domains from two open browsers                                             | Payload includes `browser` identifier (`chrome`, `edge`, `brave`, `firefox`); Windows Agent only fuses domain events matching the currently foreground browser executable.                                   | Phase 2      |

### 4.4 Backend API (`apps/backend`, NestJS + Drizzle ORM)

| STRIDE                     | Threat Scenario                                                                    | Concrete Mitigations                                                                                                                                                                                                                                                                           | Target Phase |
| -------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **Spoofing**               | Credential stuffing, JWT forgery, or timing attacks on Device API Tokens           | Passwords hashed with **Argon2id**; short-lived JWT access tokens + rotating `HttpOnly` refresh cookies; Device API Tokens shown once, stored as **SHA-256** hashes, compared with `crypto.timingSafeEqual`; immediate revocation via `devices.revoked_at`; `@nestjs/throttler` rate limiting. | Phase 1      |
| **Tampering**              | Mass-assignment, malformed batch payloads, or cross-tenant IDOR on rules/analytics | Strict DTO validation (`whitelist: true, forbidNonWhitelisted: true`); cap `/api/v1/sync` at 500 sessions per request; every query scopes strictly by authenticated `user_id` derived from JWT or `DeviceTokenGuard` (never trusting client-supplied `user_id`).                               | Phase 1      |
| **Information Disclosure** | Sensitive telemetry or secrets leaked in application logs or error stack traces    | **Pino** automatic redaction of `authorization`, `cookie`, `password`, `token`, `api_token`, and `window_title`; server-side stripping of `window_title` when `capture_window_titles = false`; sanitized production error responses; `helmet` security headers; strict env-configured CORS.    | Phase 1      |
| **Denial of Service**      | Unbounded query ranges or oversized sync payloads exhausting DB/CPU                | Max 500 sessions/batch in `/api/v1/sync`; bounded `2-hour` lookback on `(user_id, started_at)` B-tree index; request body size limits; rate limiting via `@nestjs/throttler`.                                                                                                                  | Phase 1      |
| **Elevation of Privilege** | Unauthenticated access to private endpoints or cross-user device revocation        | Default-deny guards (`JwtAuthGuard` for user routes, `DeviceTokenGuard` strictly for `/api/v1/sync`); ownership checks on every `:id` resource mutation.                                                                                                                                       | Phase 1      |

### 4.5 PostgreSQL Database (`postgres:16.16-alpine`)

| STRIDE                     | Threat Scenario                                                                                              | Concrete Mitigations                                                                                                                                                                                                                                                                            | Target Phase |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **Tampering**              | SQL injection or broken relational integrity (orphaned targets, duplicate global rules, inverted timestamps) | Parameterized queries via **Drizzle ORM**; strict DB-level `CHECK` constraints (`ended_at > started_at`, Arc Pattern single-target `CHECK`, `afk_threshold_sec BETWEEN 60 AND 3600`); `UNIQUE NULLS NOT DISTINCT` on nullable `device_id` constraints; `UNIQUE (device_id, client_session_id)`. | Phase 1      |
| **Information Disclosure** | Direct internet exposure of PostgreSQL port `5432`                                                           | Dev `docker-compose.yml` binds strictly to `127.0.0.1:5432`; production `docker-compose.prod.yml` isolates Postgres on an internal Docker network with port `5432` never published.                                                                                                             | Phase 0 / 3  |
| **Denial of Service**      | Index fragmentation or full table scans over years of telemetry                                              | Application-generated **UUIDv7** primary keys for ordered B-tree inserts; composite indexes `(user_id, started_at)` and `(user_id, canonical_app_id, started_at)`; 60-minute session chunking guarantees bounded midnight range lookups.                                                        | Phase 1      |

### 4.6 Web PWA (`apps/web-pwa`, React + Vite)

| STRIDE                                       | Threat Scenario                                                                   | Concrete Mitigations                                                                                                                                                                                                                                                      | Target Phase |
| -------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **Information Disclosure / XSS Token Theft** | XSS payload reads persistent JWT from `localStorage`                              | `access_token` is held **exclusively in JS memory** (never `localStorage` or `sessionStorage`); refresh token lives in an `HttpOnly`, `Secure` (prod), `SameSite=Lax/Strict` cookie under same-origin reverse proxy; strict CSP headers via Nginx/Caddy + React escaping. | Phase 2 / 3  |
| **Spoofing (CSRF)**                          | Cross-site request triggers state-changing API calls using ambient refresh cookie | Same-origin `/api/*` deployment with `SameSite=Lax/Strict` refresh cookie + Bearer `Authorization` header required for all mutating API endpoints (browsers do not attach Bearer tokens automatically).                                                                   | Phase 2 / 3  |

### 4.7 Infrastructure, CI/CD & Supply Chain

| STRIDE                       | Threat Scenario                                                                         | Concrete Mitigations                                                                                                                                                                                                                                                                                                                                                                 | Target Phase    |
| ---------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| **Information Disclosure**   | Accidental commit of `.env`, API tokens, or credentials                                 | Local `lefthook` `pre-commit` (`gitleaks protect --staged`) + CI `secret-scan` job (`gitleaks detect`) + `.gitignore` blocking `.env*` + `.gitleaks.toml` allowing only `CHANGE_ME_*` placeholders in `.env.example`.                                                                                                                                                                | Phase 0         |
| **Tampering / Supply Chain** | Vulnerable or malicious dependencies, unpinned container tags, or compromised PR merges | Branch protection on `main` & `develop` with required `ci-gate`; pinned Docker tags (never `:latest`); `pnpm install --frozen-lockfile`; `pnpm audit --audit-level=high`; `cargo-audit` & `cargo-deny`; CodeQL (`javascript-typescript`, `rust`); Trivy container scanning (`HIGH,CRITICAL`, `ignore-unfixed: true`); Dependabot weekly updates; `SHA256SUMS.txt` on release assets. | Phase 0 / 1 / 3 |
| **Elevation of Privilege**   | Container breakout via root process in production images                                | Multi-stage Dockerfiles running backend as non-root `node` user and web proxy as unprivileged Nginx/Caddy; strict `.dockerignore`; fail-fast Zod env validation and `${VAR:?required}` in `docker-compose.prod.yml`.                                                                                                                                                                 | Phase 3         |

---

## 5. Security Verification Cadence

- **Every Commit (Local):** `lefthook` runs `gitleaks protect --staged`, Prettier check, catalog validation, and `commitlint`.
- **Every Pull Request (CI):** `ci-pr.yml` enforces `commit-lint`, `secret-scan`, `format-check`, dependency audits (`pnpm audit`, `cargo-audit`, `cargo-deny`), catalog validation, and Trivy scanning behind `ci-gate`.
- **Continuous & Weekly:** `codeql.yml` and `dependabot.yml` monitor code and dependency vulnerabilities continuously.
- **Per Phase Milestone:** Review and update this Threat Model whenever new components or trust boundaries (such as the Phase 4 Android Agent) are introduced.
