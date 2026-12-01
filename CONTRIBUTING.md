# Contributing to Lumetir

Thank you for your interest in contributing to Lumetir. This document outlines our branching workflow, commit conventions, local tooling setup, catalog contribution process, and security/privacy standards.

By participating in this project, you agree to abide by the [Code of Conduct](./CODE_OF_CONDUCT.md).

---

## Branching Strategy (GitFlow)

Lumetir follows a strict two-branch GitFlow model:

- **`main`:** Production-ready releases only. Protected against direct pushes. Accepts `release/*` and `hotfix/*` pull requests via **Merge Commit** only (never squash, preserving the common ancestor with `develop`). Releases are tagged with SemVer (`vX.Y.Z`).
- **`develop`:** Continuous integration branch. Protected against direct pushes. Accepts `feat/*`, `fix/*`, `docs/*`, `refactor/*`, `test/*`, `chore/*`, and `security/*` pull requests via **Squash & Merge** once the mandatory `ci-gate` status check passes.

Always branch off `develop` for regular work unless you are preparing an urgent `hotfix/*` off `main`.

```bash
git checkout develop
git pull origin develop
git checkout -b feat/my-feature
```

---

## Conventional Commits

All commits and PR titles are validated by `commitlint` using [Conventional Commits](https://www.conventionalcommits.org/) with enforced monorepo scopes:

```text
<type>(<scope>): <short imperative description>
```

### Allowed Types

`feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`

### Allowed Scopes

| Scope               | Target Area                                                  |
| ------------------- | ------------------------------------------------------------ |
| `backend`           | `apps/backend` (NestJS API, Drizzle schema, domain services) |
| `web-pwa`           | `apps/web-pwa` (React + Vite + ECharts dashboard)            |
| `browser-extension` | `apps/browser-extension` (Manifest V3 extension)             |
| `windows-agent`     | `apps/windows-agent` (Rust native Windows agent)             |
| `android-agent`     | Android Kotlin agent (Phase 4)                               |
| `shared-types`      | `packages/shared-types` (OpenAPI-generated contracts)        |
| `catalog`           | `data/canonical-apps.json` and schema/validator              |
| `infra`             | Docker Compose, container files, reverse proxy configs       |
| `ci`                | `.github/workflows` and automation                           |
| `docs`              | `docs/`, ADRs, architecture docs, governance markdown        |
| `security`          | Threat model, security policies, hardening changes           |
| `repo`              | Root monorepo configuration and tooling                      |
| `release`           | Versioning, changelogs, release scripts                      |
| `deps`              | Dependency updates                                           |

### Examples

- `feat(backend): add bidirectional sync endpoint`
- `fix(windows-agent): rewind session end timestamp on afk detection`
- `feat(catalog): add jetbrains rustrover executable alias`
- `docs(security): update stride mitigations for local ipc`

---

## Local Development Setup

### 1. Required Tools

- **Node.js** `>= 22.0.0`
- **pnpm** `>= 10.0.0`
- **gitleaks** (`>= 8.x`) available on `PATH` for pre-commit secret scanning
- **Docker** (Phase 1+ for local PostgreSQL 16)
- **Rust / Cargo** (Phase 1+ for `apps/windows-agent`)

### 2. Install Dependencies and Git Hooks

```bash
pnpm install
```

Running `pnpm install` triggers `scripts/setup-hooks.mjs`, which installs **Lefthook** git hooks automatically when `.git` is present and `CI` is not set:

- **`pre-commit`** (runs in parallel):
  - Prettier format check on staged files
  - Canonical catalog validation when `data/canonical-apps*.json` changes
  - `cargo fmt --check` when Rust files in `apps/windows-agent/` change
  - `gitleaks protect --staged --redact --verbose`
- **`commit-msg`**:
  - `commitlint` validation against `commitlint.config.mjs`

Never bypass hooks with `--no-verify`.

### 3. Run Local Checks Before Opening a PR

```bash
pnpm run format:check
pnpm run validate:catalog
pnpm run lint
pnpm run typecheck
pnpm run test
```

---

## Contributing to the Canonical App Catalog

Lumetir maintains a community-editable catalog of common desktop applications, web domains, and Android packages in `data/canonical-apps.json`.

### How to Add or Update an Entry

1. Check whether the application already exists under `apps` in `data/canonical-apps.json` (you may only need to add a new alias).
2. Ensure `default_group_slug` references an existing slug in `groups`.
3. Follow identifier normalization rules:
   - `desktop_app`: lowercase executable filename (for example, `code.exe`).
   - `web_domain`: clean lowercase hostname without scheme, port, path, or whitespace (for example, `github.com`, never `https://github.com/org`).
   - `android_app`: Android application package identifier (for example, `com.slack`).
4. Validate locally:
   ```bash
   pnpm run validate:catalog
   pnpm run format:check
   ```
5. Commit using the `catalog` scope (for example, `feat(catalog): add obsidian aliases`) and open a PR against `develop`.

You can also suggest new entries without writing JSON by opening a **Catalog Entry** issue using the issue template.

---

## Security & Privacy Checklist for Contributors

Every pull request that touches code, configuration, or contracts must adhere to these invariants:

- [ ] **No secrets in code, fixtures, or commits:** Use `.env.example` with `CHANGE_ME_*` placeholders only; never commit tokens, credentials, or `.env` files.
- [ ] **Privacy by default:** `window_title` collection remains disabled by default (`capture_window_titles = false`) and is stripped server-side and redacted from logs.
- [ ] **Minimal browser permissions:** Browser extension code must never request `<all_urls>`, inject content scripts, or transmit URL paths/query strings.
- [ ] **Local IPC isolation:** Agent local HTTP endpoints must bind strictly to `127.0.0.1` and require `X-Local-Secret`.
- [ ] **Cryptographic hygiene:** Passwords hashed with Argon2id; Device API tokens stored as SHA-256 hashes and verified with constant-time comparison (`timingSafeEqual`); client-side Windows tokens stored via Windows Credential Manager / DPAPI.
- [ ] **Schema & migration safety:** Preserve PostgreSQL constraints (`UUID` PKs, `TEXT + CHECK`, explicit nullable FKs with `UNIQUE NULLS NOT DISTINCT`, `NOT EXISTS` ignore-list filtering).
- [ ] **AGPLv3 license compatibility:** New dependencies must be compatible with GNU AGPLv3.
