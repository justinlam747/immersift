# Skill trigger log

### 2026-10-10 — hook-safety

- **Trigger**: Replacing continuous viewport rendering and whole-state React subscriptions during the performance implementation.
- **File(s)**: `src/core/store.ts`, `src/core/selectorSnapshot.ts`, `src/Editor.tsx`, `src/scene/Viewport.tsx`.
- **Issues Found**: None in the changed hook logic. Selector snapshots preserve identities across inline selectors; viewport callbacks read live state and refs.
- **Action Taken**: Checked effect dependencies, subscription and event cleanup, dormant-view wakeups, and Strict Mode setup/cleanup. Added selector render-count and scheduler disposal regressions.
- **Verdict**: PREVENTIVE
