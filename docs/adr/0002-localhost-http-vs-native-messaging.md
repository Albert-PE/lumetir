# ADR-0002: Use Loopback HTTP (`127.0.0.1`) + `X-Local-Secret` Over Native Messaging

- **Status:** Accepted
- **Date:** 2026-12-01
- **Scope:** `apps/windows-agent`, `apps/browser-extension`

---

## Context

To attribute browser foreground time to specific web domains (for example, `github.com` vs. `youtube.com`) without parsing fragile window titles, the Manifest V3 browser extension (`apps/browser-extension`) must transmit active-tab hostname changes to the local Rust Windows Agent (`apps/windows-agent`).

Two standard local IPC mechanisms exist for MV3 extensions:

1. **Browser Native Messaging (`chrome.runtime.connectNative`):** Launches a dedicated native host process via `stdin`/`stdout` pipes configured through browser-specific Windows Registry keys and manifest JSON files.
2. **Loopback HTTP Server (`http://127.0.0.1:<port>`):** The already-running Windows Agent exposes a minimal local-only HTTP endpoint authenticated with a per-installation random header (`X-Local-Secret`).

## Decision

Use a **loopback-only HTTP micro-server bound strictly to `127.0.0.1`** inside the Windows Agent's single-threaded `tokio` runtime, authenticated via a shared high-entropy **`X-Local-Secret`** header copied once during setup from the Windows Agent System Tray into the browser extension popup.

The extension requests only `tabs`, `storage`, and `host_permissions: ["http://127.0.0.1/*"]`—zero `<all_urls>` permissions and zero content scripts—and sends `{ browser, domain, incognito, timestamp }` only on reactive tab/window focus transitions.

## Alternatives Considered

1. **Native Messaging:**
   - Requires writing per-browser Windows Registry keys (`Chrome`, `Edge`, `Brave`, `Firefox` each use different manifest schemas and registry roots) and pinning exact extension IDs in the native manifest.
   - Spawns an extra broker/helper process per running browser instance, complicating single-instance state fusion when a user runs Chrome and Firefox side-by-side on dual monitors.
   - Breaks silently during local development when unpacked extension IDs change.
2. **Named Pipes / Unix Domain Sockets:**
   - Not directly accessible from Manifest V3 service workers without a Native Messaging bridge.
3. **Extension-Direct Sync to Backend API:**
   - Splits desktop and browser telemetry across independent clocks and network queues, making deterministic foreground fusion, AFK rewinding, and real-time local limit timers across browser + desktop apps far less accurate.

## Consequences

- **Positive:**
  - Zero installer or Windows Registry setup required per browser; works identically across Chrome, Brave, Edge, and Firefox (and portable/unpacked builds).
  - Single-process architecture in the Windows Agent keeps idle memory `< 10 MB` and simplifies multi-browser disambiguation (`browser` field matched against the currently foreground OS process).
  - Graceful degradation: if the Windows Agent is stopped, extension fetches fail silently without popping up errors or spawning orphan processes.
- **Security Considerations & Mitigations (see Threat Model):**
  - Any local process on the machine can reach `127.0.0.1`; therefore the endpoint rejects all requests missing a valid constant-time-verified `X-Local-Secret` header and rejects non-extension origins / unexpected `Host` headers (mitigating DNS rebinding and CSRF from arbitrary web pages).
  - The server strictly binds `127.0.0.1` (never `0.0.0.0`), preventing remote LAN exposure.
  - Because payloads contain clean hostnames only (never URL paths, query strings, or auth cookies), local loopback cleartext exposure risk is minimized.
