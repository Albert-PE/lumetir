# Security Policy

Lumetir handles deeply personal behavioral telemetry (application usage, web domains, and daily routines). Security and user privacy are foundational design constraints, not afterthoughts.

---

## Supported Versions

During pre-1.0 development, security fixes are applied to the active `main` and `develop` branches and included in the latest tagged release.

| Version / Branch          | Supported |
| ------------------------- | --------- |
| Latest release (`v*.*.*`) | Yes       |
| `main` / `develop`        | Yes       |
| Older pre-releases        | No        |

---

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Instead, report vulnerabilities privately through **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab).

When submitting a report, please include:

- A clear description of the vulnerability and affected component (`backend`, `windows-agent`, `browser-extension`, `web-pwa`, `infra`, or dependencies).
- Step-by-step reproduction instructions or a minimal proof of concept.
- Potential security or privacy impact (for example, telemetry leakage, privilege escalation, auth bypass, or cross-tenant data access).
- Any suggested remediation or mitigation, if known.

### Response Expectations

- **Initial acknowledgment:** Within 72 hours.
- **Triage & severity assessment:** Within 7 calendar days.
- **Coordinated disclosure:** We work with reporters to verify fixes, prepare an advisory, and credit reporters (unless anonymity is requested) once a patched release is available.

---

## Core Privacy & Security Commitments

1. **Opt-in window titles only:** Capturing window titles is disabled by default (`user_settings.capture_window_titles = false`). When disabled, the Windows Agent omits titles and the Backend discards any `window_title` field during ingestion. Application logs (Pino) automatically redact `window_title`, authorization headers, cookies, tokens, and passwords.
2. **Hostname-only browser tracking:** The Manifest V3 browser extension requests only `tabs`, `storage`, and `http://127.0.0.1/*` permissions—never `<all_urls>` or content scripts. It strips schemes, paths, query strings, and fragments before transmission, maps internal browser URLs (`chrome://`, `file://`, etc.) to `null`, and ignores incognito/private tabs by default.
3. **Encrypted local credentials:** On Windows, the Device API Token is never stored in plaintext configuration files; it is persisted via **Windows Credential Manager / DPAPI**. On the server, tokens are displayed once at creation, stored solely as **SHA-256** hashes, and compared in constant time (`timingSafeEqual`).
4. **Loopback-only local IPC:** Communication between the browser extension and the Windows Agent binds strictly to `127.0.0.1` and requires a per-installation `X-Local-Secret` header.
5. **Hardened web authentication:** Passwords are hashed with **Argon2id**. The Web PWA holds short-lived JWT access tokens in memory only and renews them via rotating `HttpOnly` refresh cookies over same-origin HTTPS.
6. **Automated DevSecOps gates:** Every pull request runs secret scanning (`gitleaks`), dependency auditing (`pnpm audit`, `cargo-audit`, `cargo-deny`), static analysis (CodeQL), and container vulnerability scanning (Trivy).

---

## Threat Model

For our full component-by-component **STRIDE** analysis, trust boundaries, asset inventory, and phase-mapped mitigations, see [`docs/security/threat-model.md`](./docs/security/threat-model.md).
