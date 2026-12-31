# Kilim — Session Handoff

> **Updated:** 2026-12-10 (Automation Sprint on `arena/18f7cc76-miraj-carpets-site`, from `main` @ `d72d71a`)
>
> **Current state (2026-12-10):**
> - **`npm test` → 365/365 PASS.** Two commits: `dcd96db` (15 baseline test fixes), `f0b6c9b` (ТЗ §1–§14 automation).
> - Full ТЗ report: **`docs/ai-context/REPORT-TZ-2026-12-10.md`** (what/limits/where-to-verify). New module pair: `lib/hot.cjs` (§9 handover) + `lib/new-collections.cjs` (§2/§3/§13).
> - **Blockers for the owner (external):** repository secrets `SUPPLIER_LOGIN`/`SUPPLIER_PASSWORD`/`VERCEL_DEPLOY_HOOK` are missing (daily supplier sync fails at login for 10+ days — see KNOWN_ISSUES); one bot re-connect so `callback_query` reaches the webhook.
> - §7 spec-editing via chat intentionally not built (no spec-override subsystem anywhere) — documented as limitation.
> - The pre-existing sections below describe the 2026-12-05 onboarding state and remain useful context.

> **Updated:** 2026-12-05 04:30 MSK (Antigravity onboarding from Codex/Claude Code)
> **GitHub `origin/main` HEAD:** `5ce3685c2fd1927a4b4d9b3c9718e78fa577c6f9` (*Route seasonal customer consultations to Kemal until assistant release*)
> **Deadline:** 2026-12-06

## 1. Local Workspace & Worktree Map (CRITICAL)
All local worktrees share the same Git object store (`origin` → `https://github.com/nazlybeitullaeva-boop/miraj-carpets-site.git`):

| Path | Branch | HEAD | State | Status / Rule |
|---|---|---|---|---|
| `C:\Users\h4lhar\Documents\miraj-carpets-site` | `kilim/ai-context` | `5ce3685` | Clean base + `docs/ai-context/*`, `AGENTS.md`, `GEMINI.md`, `.agents/rules/` | **PRIMARY ANTIGRAVITY WORKSPACE.** Open this folder in Antigravity! |
| `C:\Users\h4lhar\.codex\worktrees\kilim-ai-recovery\Сайт Ковры` | `codex/kilim-ai-recovery` | `22af917` (1 behind `origin/main`) | **Dirty (uncommitted Codex work as of 2026-12-05 03:51)** | Holds `AI_PIPELINE=semantic-v1` + `room-preview` hardening + `output/` reports. **327/327 tests pass.** Do NOT delete or overwrite until triaged/merged! |
| `C:\Users\h4lhar\.codex\worktrees\kilim-season-launch\Сайт Ковры` | `codex/kilim-season-launch` | `5ce3685` | Clean (`node_modules` installed) | Clean mirror of `origin/main`. **167/167 tests pass.** |
| `C:\Users\h4lhar\.codex\worktrees\kilim-semantic-qa\Сайт Ковры` | `codex/kilim-semantic-qa` | `5ce3685` | Dirty (subset of `semantic-v1` only, no `node_modules`) | Superseded by `kilim-ai-recovery` for `semantic-v1` work. |
| `C:\Users\h4lhar\Documents\ChatGPT\Сайт Ковры` | `main` | `b2b04c0` (**213 behind `origin/main`**) | Dirty legacy checkout from 2026-11-27 / 12-03 | **STALE — NEVER DEPLOY!** Contains warning `AGENTS.md` from 2026-12-04 rollback incident. |

## 2. Last Confirmed Stage
1. Production `origin/main` (`5ce3685`) is stable with **167/167** unit tests passing:
   - Storefront branded **Kilim**, 1,256 base products (7,029 sizes), 84 priced collections.
   - Reviews curated (`22af917`): 130 positive reviews (125 photos) published, 7 negative hidden, zero technical copy.
   - Seasonal customer routing active (`5ce3685`): `CUSTOMER_ASSISTANT=0`, all buyer chats/Telegram route directly to Кемаль (`@Kemal_Mark_X`, `+7 978 798-13-05`).
2. Codex's last session (ended ~03:51 MSK on 2026-12-05 due to quota exhaustion) left two valuable uncommitted workstreams in `kilim-ai-recovery`:
   - **Room Preview hardening** (`lib/room-preview.cjs`, `index.html`, `tests/room-audit.test.cjs`, `tests/e2e/room-audit.cjs`) — prevents broken try-on button on text-only reseller keys, enforces strict image validation & 50s timeout.
   - **`AI_PIPELINE=semantic-v1` dialogue refactor** (`lib/dialogue.cjs`, `lib/semantic-consult.cjs`, `docs/KILIM-SEMANTIC-REFACTOR.md`, `tests/semantic-*.cjs`) — feature-flagged OFF by default; needs human QA grading before staging/release.
3. Persistent AI memory (`docs/ai-context/*`), `AGENTS.md`, `GEMINI.md`, and `.agents/rules/kilim-session-context.md` were created on branch `kilim/ai-context` in `C:\Users\h4lhar\Documents\miraj-carpets-site`.

## 3. Immediate Next Steps for the Next Session
1. **Open `C:\Users\h4lhar\Documents\miraj-carpets-site` as the Antigravity workspace** so workspace rules load automatically.
2. **Cherry-pick / port `room-preview` hardening** from `kilim-ai-recovery` onto a clean branch off `origin/main` (`5ce3685`), keeping `CUSTOMER_ASSISTANT=0` intact, and run full unit + Playwright E2E tests.
3. **Safely back up Codex's `semantic-v1` work** to a dedicated remote feature branch (e.g., `feat/semantic-v1`) so zero work is trapped only in `.codex/worktrees/`.
4. **Run pre-delivery checklist** from [`TASKS.md`](./TASKS.md) P0 (production smoke check, supplier stock sync trigger, clean test leads, verify Vercel env vars) ahead of the **2026-12-06** handoff to Кемаль.

## 4. Mandatory Session-End Update Protocol
Before finishing any engineering session on Kilim, update:
- [`PROGRESS.md`](./PROGRESS.md) — what was completed & verified.
- [`TASKS.md`](./TASKS.md) — check off done items, add newly discovered tasks.
- [`DECISIONS.md`](./DECISIONS.md) — any new architectural/product decision.
- [`KNOWN_ISSUES.md`](./KNOWN_ISSUES.md) — newly discovered or resolved bugs.
- [`TEST_REPORT.md`](./TEST_REPORT.md) — latest test counts, commands, and dates.
- [`HANDOFF.md`](./HANDOFF.md) — current HEAD, active branch, exact next step.


## 2026-12-31 — ByteUp footer attribution
- Based on `main` at `2eee687`; attribution changes only. Public VPS `kilim.site` requires separate deployment; SSH connection was denied from current execution environment. Do not overwrite any VPS-local catalog or configuration.
- Next: deploy only the footer commit after verifying VPS Git state, restart the existing service if required, and smoke-test the live domain.
