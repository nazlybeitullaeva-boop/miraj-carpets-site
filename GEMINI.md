# GEMINI.md — Kilim Workspace Entry Point

Always follow [AGENTS.md](./AGENTS.md) and the persistent project memory under `docs/ai-context/`.

## At the Start of Every Session
1. Read `docs/ai-context/HANDOFF.md`, `docs/ai-context/PROJECT_CONTEXT.md`, `docs/ai-context/DECISIONS.md`, `docs/ai-context/TASKS.md`, and `docs/ai-context/KNOWN_ISSUES.md`.
2. Read `docs/ai-context/ARCHITECTURE.md`, `docs/ai-context/BUSINESS_RULES.md`, `docs/ai-context/SUPPLIERS.md`, `docs/ai-context/TEST_REPORT.md`, or `docs/ai-context/DEPLOYMENT.md` whenever your task touches those areas.
3. Check `git status -sb` and `git log -n 10 --oneline` before editing anything.
4. Continue from the last confirmed stage without duplicating completed work.

## At the End of Every Engineering Session
Update `docs/ai-context/PROGRESS.md`, `TASKS.md`, `DECISIONS.md`, `KNOWN_ISSUES.md`, `TEST_REPORT.md`, and `HANDOFF.md` so the next session starts with zero lost context.
