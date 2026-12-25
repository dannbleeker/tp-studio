#!/usr/bin/env node
/**
 * Session 84 — Claude Code `PreToolUse` hook for the Bash tool.
 *
 * Fires before every Bash tool call and gates two git commands:
 *
 *   - `git commit` → `tsc --noEmit` + `biome check`. Vitest is NOT run
 *     here, it is too slow for an every-commit gate. `/session-end` runs
 *     the full suite.
 *   - `git push` → `vite build` must succeed.
 *
 * A command line that does both gets both gates.
 *
 * The hook reads JSON on stdin: `{ tool_name: "Bash", tool_input: { command, ... } }`.
 * Exit 0  = allow.
 * Exit 2  = block; stderr is shown to Claude (and to the user) so the
 *           reason is visible.
 * Other   = error in the hook itself; Claude logs + ignores.
 *
 * Keep it idempotent and side-effect-free beyond the validation itself.
 */

'use strict';

const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

// Tools run through their node entry points, the same ones preflight.mjs and
// lint-staged use. `execSync` hands its string to cmd.exe on Windows, which
// parses `node_modules/.bin/tsc` as the command `node_modules` plus a `/.bin`
// switch, so the old .bin form failed on the workstation every time and only
// worked in the Linux web container.
const TSC = 'node ./node_modules/typescript/bin/tsc';
const BIOME = 'node ./node_modules/@biomejs/biome/bin/biome';
const VITE = 'node ./node_modules/vite/bin/vite.js';

const readStdin = () => {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
};

/**
 * Matches `git <subcommand>` anywhere in a command line, including after global
 * options (`git -C dir commit`, `git -c key="a b" push`), a path to the binary,
 * or inside `bash -c "…"` and `$(…)`. The subcommand has to come straight after
 * git's own options, so `git stash push` and `git log commit` don't count.
 *
 * It reads text, not shell grammar, so a commit message that mentions
 * `git push` also triggers. That costs one extra check; a missed command costs
 * the gate.
 */
const gitSubcommand = (name) => {
  const value = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'])+`;
  const withValue = String.raw`(?:-[Cc]|--(?:git-dir|work-tree|namespace|super-prefix|config-env))\s+${value}`;
  const option = `(?:${withValue}|-${value})`;
  return new RegExp(
    String.raw`(?:^|[^\w-])git(?:\.exe)?["']?\s+(?:${option}\s+)*${name}(?![\w-])`,
    'i'
  );
};

const COMMIT = gitSubcommand('commit');
const PUSH = gitSubcommand('push');

/** Which gates a Bash command line needs. */
const gatesFor = (command) => {
  // A backslash at the end of a line continues it.
  const line = command.replace(/\\\r?\n/g, ' ');
  return { commit: COMMIT.test(line), push: PUSH.test(line) };
};

/** Runs a check; returns its output tail when it fails, null when it passes. */
const failureOf = (command, tailLength) => {
  try {
    execSync(command, { cwd: PROJECT_ROOT, stdio: 'pipe' });
    return null;
  } catch (err) {
    return (String(err.stdout ?? '') + String(err.stderr ?? '')).slice(-tailLength);
  }
};

const block = (message) => {
  process.stderr.write(message);
  process.exit(2);
};

const commitGate = () => {
  const failures = [];
  const types = failureOf(`${TSC} --noEmit`, 2000);
  if (types !== null) failures.push(`tsc --noEmit failed:\n${types}`);
  // SCOPED to `src tests`, matching package.json's `lint` script and what
  // CI actually runs. Unscoped, this walked the whole repo including
  // `public/` — and the moment the Stats workflow started committing a
  // generated `public/dashboard.html`, the hook blocked EVERY commit over
  // lint findings in a file CI never checks. A gate that fails on something
  // CI passes isn't a gate, it's a detour: the only way through is
  // CLAUDE_SKIP_COMMIT_GATE=1, which switches off the tsc check too.
  const lint = failureOf(`${BIOME} check src tests`, 2000);
  if (lint !== null) failures.push(`biome check failed:\n${lint}`);
  if (failures.length > 0) {
    block(
      `pre-commit gate failed.\n\n${failures.join('\n\n')}\n\nFix the issues above, or set CLAUDE_SKIP_COMMIT_GATE=1 for an explicit bypass.\n`
    );
  }
};

/**
 * Session 100 — `vite build` must succeed before a push. The commit gate's
 * `tsc --noEmit` doesn't see Rollup and plugin failures, manualChunks
 * regressions or PWA precache errors, and Session 99 lost a CI round-trip to
 * one. The bundle budget stays in `/session-end`.
 *
 * Every push is gated, not only `git push origin main`. A bare `git push` goes
 * wherever the current branch points, and `git checkout main && git push` only
 * lands on main after this hook has already run, so the target can't be read
 * reliably up front.
 */
const pushGate = () => {
  const build = failureOf(`${VITE} build`, 3000);
  if (build !== null) {
    block(
      `pre-push gate failed: \`vite build\` errored.\n\n${build}\n\nFix the build (or set CLAUDE_SKIP_PUSH_GATE=1 to bypass) before pushing.\n`
    );
  }
};

const main = () => {
  let payload;
  try {
    payload = JSON.parse(readStdin());
  } catch {
    // No JSON on stdin — not a real hook invocation. Allow.
    return;
  }
  if (payload.tool_name !== 'Bash') return;
  const gates = gatesFor(String(payload.tool_input?.command ?? ''));
  if (gates.commit && process.env.CLAUDE_SKIP_COMMIT_GATE !== '1') commitGate();
  if (gates.push && process.env.CLAUDE_SKIP_PUSH_GATE !== '1') pushGate();
};

// Required by the test for `gatesFor`; only run the gate as a script.
if (require.main === module) main();

module.exports = { gatesFor };
