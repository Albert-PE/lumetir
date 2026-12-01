# ADR-0003: Group-Based Focus Blocks and Objective Metrics Without Productivity Scores

- **Status:** Accepted
- **Date:** 2026-12-01
- **Scope:** `apps/backend` (`analytics/`), `apps/web-pwa`, PostgreSQL schema (`app_groups`, `user_settings`, `goals`)

---

## Context

Many traditional screen-time trackers compute an arbitrary "Productivity Score" (e.g., `-2` for social media, `+2` for IDEs, combined into a `0–100%` daily grade) and encourage users to manually split or edit past sessions to "fix" their score. In practice:

- Moralizing numeric scores create guilt rather than insight and break down when context varies (for example, watching a technical conference talk on YouTube or answering a colleague on Slack).
- Per-application focus detection falsely penalizes real deep work: a software engineer alternating between `VS Code`, `Windows Terminal`, and `github.com` is in a single uninterrupted flow state, not "context switching" every 20 seconds.
- Allowing arbitrary manual session editing undermines data trustworthiness and adds daily maintenance friction.

## Decision

1. **No moral productivity scores and no manual session editing:** Lumetir records and displays objective behavioral metrics only: foreground active duration, automatic canonical grouping, focus blocks, goal compliance (including **Accumulated Extra Time**), and usage-limit overrun/reminder events. Users control noise non-destructively via `user_ignored_identifiers`.
2. **Group-based focus blocks (`app_groups.is_focusable`):**
   - Groups carry an explicit boolean flag `is_focusable` (default `true` for groups such as `development`, `design`, and `productivity`; `false` for `communication`, `social`, `media`, `gaming`, etc., fully customizable per user).
   - Focus blocks and context-switching fragmentation are calculated in a **pure NestJS domain service** over the chronologically ordered sessions of the requested range (`< 1 ms` in memory).
   - Switching between different apps/domains inside the **same** focusable group preserves the continuous focus block.
   - Brief excursions outside the group shorter than `user_settings.focus_grace_sec` (default `60 s`) do not break an active focus block.
   - Sustained blocks meeting or exceeding `user_settings.focus_min_block_sec` (default `1500 s` / 25 minutes) are reported as focus blocks; sustained transitions between distinct groups increment context-switching counts.
3. **Versioned goals & overflow stack:**
   - Editing a goal closes the prior row (`effective_to = yesterday`) and opens a new row sharing the same `goal_series_id` (`effective_from = today`), preserving historical accuracy.
   - Daily goals are evaluated strictly per day; weekly and monthly goals are evaluated cumulatively across the period.
   - Time beyond a met goal (`GREATEST(0, actual_sec - target_sec)`) accrues into an **Accumulated Extra Time** overflow stack—visually reset weekly while preserved historically per month.

## Alternatives Considered

1. **Weighted Productivity Score (`-2..+2`):** Rejected because weights are subjective, distort mixed-purpose domains, and turn reflection into vanity score optimization.
2. **SQL Window-Function Focus Calculation:** Expressing grace-period bridging and intra-group session merging purely in SQL leads to opaque recursive CTEs that are hard to unit test. Computing focus blocks in a deterministic pure TypeScript domain service over already-clipped SQL session rows runs in `< 1 ms` and enables exhaustive unit testing of edge cases.
3. **Single-App Focus Detection:** Rejected because multi-tool workflows (`IDE + Terminal + Docs`) are the norm for knowledge work.

## Consequences

- **Positive:**
  - Honest, non-judgmental analytics aligned with real multi-tool workflows.
  - Pure domain service for focus/fragmentation logic is trivial to test and evolve without database schema changes.
  - Historical goal reports never rewrite the past when a user raises or lowers a target.
- **Trade-offs:**
  - Users migrating from score-based trackers will not see a single "78% productive" badge; instead, the PWA surfaces concrete figures (total focus hours, longest focus block, goal completion, and limit overruns).
