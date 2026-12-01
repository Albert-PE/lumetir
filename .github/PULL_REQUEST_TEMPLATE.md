## Summary

<!-- Briefly describe what this pull request changes and why. -->

## Related Issues

<!-- Link related issues, e.g., Closes #123 -->

## Scope & Type of Change

- [ ] `feat` (new feature)
- [ ] `fix` (bug fix)
- [ ] `refactor` / `perf`
- [ ] `docs` / `catalog`
- [ ] `security` / `infra` / `ci`
- [ ] `chore` / `test`

## Verification & Tests

<!-- Describe how you tested these changes locally (commands run, edge cases checked). -->

- [ ] `pnpm run format:check`
- [ ] `pnpm run validate:catalog` (if `data/canonical-apps*.json` changed)
- [ ] Workspace `lint`, `typecheck`, and `test` pass (if applicable)
- [ ] Rust `cargo fmt --check`, `cargo clippy -- -D warnings`, and `cargo test` pass (if `apps/windows-agent` changed)

## Security & Privacy Checklist

- [ ] No secrets, tokens, or `.env` files are committed (`gitleaks` passes).
- [ ] `window_title` capture remains disabled by default and is never logged.
- [ ] Browser extension changes preserve hostname-only tracking and minimal MV3 permissions (no `<all_urls>`, no content scripts).
- [ ] Local IPC endpoints bind strictly to `127.0.0.1` and require `X-Local-Secret`.
- [ ] Authentication and authorization invariants remain intact (Argon2id, SHA-256 + `timingSafeEqual` for device tokens, DPAPI on Windows, user/tenant scoping on queries).
- [ ] Any new dependencies are compatible with GNU AGPLv3.
