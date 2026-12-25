import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const { gatesFor } = createRequire(import.meta.url)('../../.claude/hooks/pre-bash-gate.cjs') as {
  gatesFor: (command: string) => { commit: boolean; push: boolean };
};

const gates = (command: string) => {
  const { commit, push } = gatesFor(command);
  return [commit && 'commit', push && 'push'].filter(Boolean).join('+');
};

describe('pre-bash-gate', () => {
  it.each([
    ['git commit -m "x"', 'commit'],
    ['git push origin main', 'push'],
    // One command line that does both used to skip the build check.
    ['git commit -m "x" && git push origin main', 'commit+push'],
    ['git add -A\ngit commit -F - <<E\nfix: x\nE\ngit push', 'commit+push'],
    // These used to skip the hook altogether.
    ['git push', 'push'],
    ['git push -u origin some-branch', 'push'],
    ['git -C /c/devtools/tp-studio commit -m x', 'commit'],
    ['git -C "/c/my code/tp-studio" push', 'push'],
    ['git -c user.name="A B" -c core.x=1 commit', 'commit'],
    ['git --git-dir=/r/.git --no-pager push', 'push'],
    ['git --git-dir /r/.git push', 'push'],
    ['git \\\n  push origin main', 'push'],
    ['"/c/Program Files/Git/bin/git.exe" push', 'push'],
    ['bash -c "git push"', 'push'],
    ['(cd x; git commit)', 'commit'],
  ])('gates %j', (command, expected) => {
    expect(gates(command)).toBe(expected);
  });

  it.each([
    'git status',
    'git stash push -m wip',
    'git log --grep commit',
    'git commit-graph write',
    'git show push-notes',
    'git log origin/main..HEAD',
    'legit push',
    'node scripts/preflight.mjs',
  ])('leaves %j alone', (command) => {
    expect(gates(command)).toBe('');
  });
});
