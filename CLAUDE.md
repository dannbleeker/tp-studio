# TP Studio — Claude Code project primer

A short orientation file Claude reads at session start so it doesn't have to re-derive project shape every time. Recent per-session detail lives in `CHANGELOG.md`; this primer stays version-light so it doesn't re-stale.

## What this project is

A free, local-first web app for building Theory-of-Constraints diagrams (Goal Tree / Current Reality Tree / Future Reality Tree / Prerequisite Tree / Transition Tree / Evaporating Cloud / Strategy & Tactics / Negative Branch / Freeform). Single-page React **PWA** — no server, no auth. State lives in `localStorage` (debounced auto-save) with JSON + 2× PNG export for sharing, **multi-document tabs**, and optional **File System Access** ("Save to file…/Open from file…", Chromium-only — deliberately *not* a cloud/OneDrive API).

Owner: Dann Bleeker Pedersen. Repo: <https://github.com/dannbleeker/tp-studio>. Default branch: `main` (auto-deploys to GitHub Pages).

## Stack at a glance

- **React 19** + **Vite** + **TypeScript** strict (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`).
- **@xyflow/react** (React Flow) for the canvas. **dagre** for auto-layout (lazy-loaded) + a custom obstacle-aware edge router (`src/domain/edgeRouting.ts`).
- **Zustand 5** for state — split into sliced stores (see `src/store/` below).
- **Tailwind 4** + small custom design tokens in `src/domain/tokens.ts`.
- **Vitest** + **jsdom** for unit/component tests. **Playwright** for e2e (real Chromium). **Biome** lint + format (`biome.json`). **knip** for dead-code.
- **pnpm 10** / **Node 22+**. Invoke tooling through the node entry points rather than `pnpm`/`npx` (see **Environment** — whether `pnpm install` is forbidden or mandatory depends on which of the two you're in).

## Directory shape

```
src/
  domain/         — pure data + algorithms (no React imports), unit-tested
    types/          — TPDocument / Entity / Edge / Group / Assumption shapes; SchemaVersion
    factory.ts      — createDocument / createEntity / createEdge (default state)
    persistence.ts  — barrel → persistenceJson (import/export) + persistenceStorage (localStorage + tab slots)
    migrations/     — schema v1 → v10 (current); CURRENT_SCHEMA_VERSION
    graph.ts        — barrel → graphCore (cached queries/indices) / graphReach / graphPrune
    edgeRouting.ts  — barrel → edgeGeometry / edgeBezier / edgeVisibilityGraph (visibility-graph + A*)
    validators/     — CLR rules per diagram type; patterns/ — the library diagrams
  store/          — Zustand sliced store
    index.ts        — composes slices; exports useDocumentStore + resetStoreForTest
    documentSlice/  — docMetaSlice, entities/, edgesSlice, groupsSlice (route through applyDocChange)
    uiSlice/        — selection, dialogs, contextMenu, preferences; historySlice, revisionsSlice
  components/     — canvas/ (Canvas + TPNode + TPEdge + overlays) · inspector/ · command-palette/ ·
                    toolbar/ · comments/ · settings/ · ui/
  services/       — side-effecting code: persistence schedule, exporters/, fileSystemAccess, logger.ts
  i18n/           — message catalogue + locale registry. `locales/en.ts` is the source of truth;
                    `Messages = typeof en` makes a future locale compile-checked. See docs/I18N.md.
  hooks/          — shared React hooks
tests/            — Vitest tests, mirroring src/
e2e/              — Playwright specs (+ Linux-only visual snapshots)
docs/             — guide/ (the practitioner book) + design notes
.claude/          — project-local Claude config (commands, hooks, agent, skill — see below)
```

## Conventions

- **Domain-first.** Data-model changes land in `src/domain/` first (types + factory + persistence + validator + test), then the store, then UI — never the other way around.
- **Additive-by-default.** New persisted fields are *optional* on `TPDocument` / `Entity` so old docs load unchanged — schema stays `10`, no migration. This discipline is what keeps the basic tools simple while features accrete.
- **One slice per concern.** Doc-touching actions live in `documentSlice/*` and route through `applyDocChange` so persistence + history happen automatically. UI-only state lives in `uiSlice/*`.
- **Strict TypeScript, no `any`** — prefer `unknown` + narrowing. The rare legitimate escape uses `// biome-ignore lint/suspicious/noExplicitAny: <reason>`.
- **Comments explain _why_, not _what_** — capture the decision, the trade-off, the alternative rejected. (The `session-reviewer` agent flags new comments that just narrate code.)
- **User-facing copy goes through the message catalogue** (`src/i18n/locales/en.ts`) on any surface that
  has already been converted — `useT()` in a render, a `(messageKey, params)` pair for anything below the
  React boundary (see `Warning` and `NextStep`). Domain modules keep the STRUCTURE (which rules/steps/
  shortcuts exist, in what order) and the catalogue holds the COPY, keyed by an id that is already stable.
  Interpolate rather than concatenate, so word order stays the translator's. `docs/I18N.md` is the contract;
  `NEXT_STEPS.md` tracks which surfaces are converted and the three seams still parked.
- **Logging goes through `src/services/logger.ts`** (`log.{info,warn,error}`), never raw `console.*` in committed source.
- **Docs stay in sync, same session as code:** CHANGELOG.md (always) · USER_GUIDE.md + README.md (user-facing) · NEXT_STEPS.md (backlog). The book is `docs/guide/*.md` — commit only the Markdown; a GH Actions workflow rebuilds the PDF/EPUB.

## The gate + session-end workflow (Dann's standing rules)

Run via the **`/session-end`** command, which encodes this without freelancing:

1. **First test round** — all must exit 0: `tsc --noEmit`, `biome check`, `vitest run`, `vite build`, `node scripts/check-bundle-size.mjs`. (knip too for dead-code passes.) Stop and fix on any red — don't refactor on a red diff.
2. **Maintainability refactor pass** via the `session-reviewer` subagent on the uncommitted diff. Skip only if Dann says so.
3. **Second test round** — same gates, catches refactor regressions.
4. **Commit without asking.** Once the second round is green, commit and carry the block through push, CI and the notification, then say what landed. This is Dann's standing rule ("Land every green work block"), and it is not a permission gate. Stop and ask only when the change is risky or hard to reverse (schema migration, data deletion, dependency bump, security or licence), the work is still WIP, you find stray unrelated changes, or CI stays red after goal-seeking. If Dann says "hold" or "don't push", honour it for the session. **Exception, Dependabot:** the weekly Dependabot review (scheduled task, rules in `dannbleeker/repo-automation/dependabot-policy.md`) and any session Dann points at Dependabot PRs may fix and merge dependency bumps without asking, once the full gate (`node scripts/preflight.mjs --coverage`) and CI are green. That includes majors and repairs to Dependabot's lockfiles. Still ask before anything that loosens a gate (coverage floors, bundle budgets, disabled rules or tests) or changes what users see. Dann set this on 2026-11-03. Conventional Commits (`feat:`/`fix:`/`docs:`/`refactor:`/`chore:`/`test:`), one commit per logical change, multi-line message via heredoc.
   **Co-Authored-By trailer:** copy it from the harness's attribution instruction for the current session. Don't take it from this file, from memory or from an old commit. It tracks the model, so any copy goes stale.
5. **Push** to `origin/main`.
6. **Watch CI** — both `CI` (lint+types+tests+build) and `Deploy to GitHub Pages` must return `success`. Use `gh run watch <id>` to keep busy while waiting, but **do NOT rely on `--exit-status`** — it follows one job and can report green while another job is red. After the watch returns, cross-check ALL runs for the HEAD sha:
   ```bash
   SHA=$(git rev-parse HEAD)
   gh run list --branch main --limit 12 --json headSha,conclusion,name \
     --jq ".[] | select(.headSha==\"$SHA\") | \"\(.name): \(.conclusion)\""
   ```
   Every line must say `success`. Pull failure traces with `gh run view <id> --log-failed`. **main must never stay red.** (No `gh` on the web/remote environment — use `mcp__github__pull_request_read` with `method: "get_check_runs"` for the same all-runs cross-check.)
7. **Goal-seek** failures from real evidence (`gh run view <id> --log-failed`, `gh run download <id> -n playwright-report`), not guesses. Fire `PushNotification` on a real blocker or on green.

Also at session end: **prune `NEXT_STEPS.md`** — delete any item that shipped this session (it now lives in CHANGELOG). Keep only genuinely-open items + the reference tail. Don't ask; just do it.

A `PreToolUse` hook (`.claude/hooks/pre-bash-gate.cjs`) already blocks `git commit` unless tsc+biome pass and every `git push` unless `vite build` passes, also when both are in one command line. **`/gate`** runs the whole gate on demand mid-session (no commit).

## Project tooling (in `.claude/`)

- **Commands:** `/session-end` (close-out ritual) · `/show-backlog` (NEXT_STEPS view) · `/gate` (on-demand full gate).
- **Subagent:** `session-reviewer` (diff-reviewer for the refactor pass, runs on sonnet). **Every sub-agent runs on sonnet** (Dann's standing rule, 2026-10-04): pass `model: "sonnet"` on each Agent call and on every workflow `agent()`. Opus only after Dann says yes in chat, and say why it needs it.
- **Skill:** `tp-studio-import` (seed a diagram into the running app).
- **Hooks:** `pre-bash-gate` (commit/push gate) + `post-bash-watch-ci` (CI nudge).

## Multi-area research — use parallel sub-agents

When the next step is "look at how X works here" and X spans 2+ modules/directories, send parallel sub-agents in a **single message** rather than searching serially — the per-prompt cost is far less than the conversation-context cost of inline grep round-trips. A single agent is fine when the question is scoped to one place. Rule of thumb: **about to do 2+ grep/glob round-trips in different areas → send parallel sub-agents instead.** (This pattern has paid off repeatedly — e.g. the 4-agent canvas sweeps in Sessions 168/172.) Run them on sonnet, like every sub-agent (see **Project tooling**).

## Visual / canvas changes — self-verify before asking Dann

For any change to how the canvas **looks** (edge routing, layout, node rendering, overlaps): produce a rendered image and verify it yourself **before** asking Dann to review. His review is for taste/polish, not catching a bug you could have caught.

**Headless verification harness (no browser needed — the fast default; the old "Playwright Chromium is AppLocker-blocked" reason no longer applies at `C:\devtools`, but headless geometry is still quicker for canvas checks):**
1. Write a throwaway vitest test that builds a doc + positions, calls the real pure helper (e.g. `computeEdgeRoutes`), and `writeFileSync`s the geometry as JSON (node boxes from `nodeSizeFor` + positions; edge `route.d` strings).
2. A Python script (**Pillow is installed**; use `ImageDraw`) reads the JSON, parses each `d` (M/L/C tokens), samples cubics, draws boxes + polylines, and programmatically reports any sample point inside a non-endpoint box ("CROSSES BEHIND" vs "CLEAR"). Read the PNG to view.
3. Stress-test multiple layouts (even spacing, tight, obstacle-near-an-end). Delete the throwaway test before commit; keep a permanent geometric clearance assertion in the real suite instead.

Key: `nodeSizeFor` returns a fixed `NODE_WIDTH` (220) — the obstacle box equals the visible card exactly.

## Plan mode for L-effort features

For **L (large)** features — multi-file, new module, design ambiguity, schema/migration, cross-cutting — pause and offer plan-mode review before coding:

> "This is L-effort with [these unknowns]. Want a 60-second plan first, or just code?"

The plan covers files to create/touch, signatures, test strategy, alternatives rejected, and cross-cutting concerns. For **S/M** items (single file, clear scope) skip it — the round-trip isn't worth it.

## Environment — there are two, and they need different instructions

TP Studio is worked on from two places, and several instructions that are correct in one are actively
wrong in the other. **Check which you're in before following anything below:** `/c/devtools/tp-studio`
exists → **workstation**; a Linux path like `/home/user/tp-studio` → **web / remote**.

### Shared — true in both

- **Run tools via their node entry points** (portable + what `preflight.mjs`/lint-staged use):
  - `node ./node_modules/typescript/bin/tsc --noEmit`
  - `node ./node_modules/@biomejs/biome/bin/biome check src tests` — autofix with `--write` (formatter + organizeImports). **Run it locally before every push** — no more hand-matching from the CI diff.
  - **Never run `--write --unsafe` across `src tests`.** Session 213 did, and it silently rewrote four files outside the change: it turned the deliberate `doc.entities['toString']` bracket access in `tests/domain/migrationsRoundTrip.test.ts` into dot access (a type error the adjacent comment explains), stripped two load-bearing `!important`s from `src/styles/print.css`, and churned two more. The remaining unsafe findings in this repo are intentionally unfixed, so the flag has nothing to win and a broken build to lose. If Tailwind class sorting genuinely needs it, scope it to the files you changed: `biome check --write --unsafe <paths>`.
  - `node ./node_modules/knip/bin/knip.js --no-progress` (Session 180: knip.json code-rules are `error`, so it EXITS NON-ZERO on unused files/exports/types/duplicates/enumMembers — gates locally, matching CI; deps/resolution rules stay `warn`. Folded into `preflight.mjs`.)
  - `node ./node_modules/vitest/vitest.mjs run [substring]` (`--coverage` for coverage)
  - `node ./node_modules/vite/bin/vite.js build`
  - `node ./scripts/check-bundle-size.mjs` (after a build) — fails CI if a chunk exceeds `bundle-budget.json` + 10% slop; re-pin the budget deliberately when a feature legitimately grows a chunk.
- **Before every push, run the whole gate in one shot: `node scripts/preflight.mjs`** (tsc → biome → knip → vitest → build → bundle-size, fail-fast; `--fast` = static checks only, ~15s). It mirrors CI's lint-types + tests-build jobs; add **`--coverage`** for CI's gated coverage thresholds and **`--e2e`** for the Playwright job (not in the default run). Don't run the checks piecemeal — that's how two red-CI rounds shipped E6.
- **Coverage concurrency:** never run two `vitest … --coverage` processes at once — they share `coverage/.tmp` and both crash.
- **Never commit a locally-rendered `visual-*` snapshot baseline** from either environment — neither matches the CI runner. Refresh them via the `Update visual snapshots` workflow and cherry-pick only the affected PNGs. **`docs/guide/screenshots/` is the exception**: those are illustrations, not pinned baselines, so regenerating and committing them locally is fine (Session 210 did exactly that, and CI's `e2e` job confirmed it).
- **PWA stale cache:** `registerType:'prompt'` (vite.config.ts) → a plain reload (even Ctrl+Shift+R) can't beat the cached `sw.js`. Force a fresh build via Ctrl+K → "Check for updates" → "Refresh now", or DevTools → Application → Service Workers → Unregister → reload. The Pages CDN can briefly serve a stale `sw.js`, so the in-app update check can false-negative right after a deploy.

### Windows workstation (corporate AppLocker)

- **Working directory: move in once, don't prefix.** The repo lives at `C:\devtools\tp-studio` (off OneDrive). If the session didn't start there, move into it once at the start (the desktop app's `change_directory` tool, or launch Claude from the repo) so this file and `.claude/settings.json` apply, then run commands bare. **Don't prefix every Bash call with `cd /c/devtools/tp-studio &&`.** That is Dann's global rule (2026-10-03): the prefix was 9,000 of 21,000 Bash calls in his log review.
- **Cwd drift still happens, so know the symptom.** Bash commands, especially background ones, can start in the OneDrive session dir instead. Then `git`, `node …/bin/…` and Playwright fail with `Cannot find module C:\…\Desktop\node_modules\…` or "not a git repository". That error means the cwd moved: move back into the repo and re-run, rather than prefixing every later call. A single background command that has to survive drift can carry its own `cd` (or use `git -C /c/devtools/tp-studio …` for git/gh); that is the exception, not the default.
- **AppLocker — allow-listed at `C:\devtools` (Session 181).** `Get-AppLockerPolicy -Effective`: **Script** collection *Enabled* + Allow rule `%OSDRIVE%\DEVTOOLS\*`; **Exe** collection *AuditOnly*. The script-shim block that used to break `pnpm lint` / `biome.CMD` / the pre-commit hook is **gone here** — the native `biome.exe`, the `.CMD`/`.ps1` shims, and `pnpm exec biome` all run directly. It only bit at the old, un-allow-listed `C:\dev`. PowerShell is in **Constrained Language Mode**, so `npm.ps1`/`pnpm.ps1` break regardless of path — use Bash or the node bins above.
- **`gh` on PATH works** (full path `"/c/Program Files/GitHub CLI/gh.exe"`), so the session-end CI watch (`gh run watch` / `gh run list --json`) works as written.
- **Playwright runs locally** (Session 169): `node ./node_modules/vite/bin/vite.js preview --port 4173 --strictPort` (background) → `node ./node_modules/@playwright/test/cli.js test e2e/<spec> --reporter=list` (`reuseExistingServer` reuses the preview). `visual-*` snapshots are Linux-only and **fail on Windows**; CI's `e2e` job is authoritative.
- **Pushes go direct to `origin/main`** — single-developer flow, no PR review, CI on main is the gate (see `.claude/settings.json` `autoMode`).

### Claude Code on the web / remote (Linux container)

Verified in Session 210–211. Four workstation rules above invert here:

- **`pnpm install` is REQUIRED, not the exception.** The container clones fresh with no `node_modules`, so nothing — not `tsc`, not `vitest`, not the `pre-bash-gate` commit hook — runs until you install. A `SessionStart` hook does this automatically; if it hasn't run, do it by hand first.
- **No working-directory move.** `/c/devtools/tp-studio` doesn't exist here, and the repo is already the cwd.
- **No `gh` CLI.** All GitHub work goes through the `mcp__github__*` MCP tools. The session-end ritual's `gh run watch` / `gh run list --json` cross-check has no direct equivalent: use `mcp__github__pull_request_read` with `method: "get_check_runs"`, which lists every check run on the head sha — the same "cross-check ALL runs" the ritual asks for.
- **Playwright's browser may not match the pinned version.** Chromium is pre-installed at `/opt/pw-browsers` with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, and its build can lag `@playwright/test` (1194 vs 1223 in Session 210), which fails at launch. **Don't run `playwright install`** — point at the installed binary instead (`launchOptions.executablePath`, or symlink the expected version directory). CI's `e2e` job runs the correct pinned browser and stays authoritative.
- **Work lands on a branch + PR**, not direct to `main` — the remote session is given a designated branch. The `autoMode` note about direct-to-`main` pushes describes the workstation flow only.

## Current state highlights

- **schemaVersion 10** — migrations registry handles v1 → v10 (`src/domain/migrations/`). New fields are optional, so most changes need no migration.
- **5,000+ Vitest** unit/component tests across 436 files + a Playwright e2e suite. Exact counts live in `public/stats.json` (regenerated by the `Stats` workflow) — read them there rather than hand-maintaining a copy here; this line is a floor, kept round on purpose. The full TP-completeness arc vs Cohen's *TP Basics* (Cloud progression + U-Shape + the smaller gaps) has shipped; recent work is rendering/UX polish + maintainability.
- **Bundle ceilings** are enforced by `node scripts/check-bundle-size.mjs` (part of the gate); CI fails on regressions.

## Where to look for "why was this built like this?"

`CHANGELOG.md` per-session entries explain decisions — Sessions 150+ live there, and **Sessions 1–149 are in `docs/CHANGELOG-archive.md`** (same format; split in Session 211 so the current file opens on current history). Grep both when tracing an old decision. `NEXT_STEPS.md` carries the live backlog + intentional-parking rationale. `docs/` holds design notes (e.g. `RENDER_ENGINE_NOTES.md`, `EDGE_ROUTING_PROPOSAL.md`).
