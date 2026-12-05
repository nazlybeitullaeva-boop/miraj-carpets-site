---
trigger: always_on
description: Automatically load Kilim persistent AI context memory at the start of every session and enforce core architectural/business guardrails.
---

# Kilim Persistent Memory & Session Rule

At the start of EVERY new conversation or task in this workspace:

1. **Restore context from `docs/ai-context/` before editing code or making recommendations:**
   - Read `docs/ai-context/HANDOFF.md` (last confirmed stage, active branches/worktrees, immediate next steps).
   - Read `docs/ai-context/PROJECT_CONTEXT.md` (production state, inventory, active launch flags).
   - Read `docs/ai-context/DECISIONS.md` (non-reversible architectural decisions).
   - Read `docs/ai-context/TASKS.md` (current prioritized tasks).
   - Read `docs/ai-context/KNOWN_ISSUES.md` (open bugs, provider blockers, risks).
   - Read `docs/ai-context/ARCHITECTURE.md`, `BUSINESS_RULES.md`, `SUPPLIERS.md`, `TEST_REPORT.md`, and `DEPLOYMENT.md` as relevant to the current task.
2. **Inspect Git state** (`git status -sb`, `git log -n 10 --oneline`) before changing files.
3. **Never violate `AGENTS.md` invariants:**
   - Do not add a 13th file in `api/` (Vercel Hobby 12-function cap).
   - Do not rename `mirazh_*` DB/internal identifiers; always use **Kilim** in public UI.
   - Do not enable online payments (`LIVE_PAYMENTS_ENABLED`) or customer AI (`CUSTOMER_ASSISTANT=1`) without explicit owner approval.
   - Never deploy from the stale legacy checkout `C:\Users\h4lhar\Documents\ChatGPT\Сайт Ковры`.
   - Rebuild `assets/site.css` (`npm run build:css`) whenever Tailwind classes change, and verify with `npm test`.
4. **Persist memory before ending the session:** update `docs/ai-context/PROGRESS.md`, `TASKS.md`, `DECISIONS.md`, `KNOWN_ISSUES.md`, `TEST_REPORT.md`, and `HANDOFF.md` with verified changes and test results.
