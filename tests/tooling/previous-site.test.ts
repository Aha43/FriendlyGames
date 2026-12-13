// The v0.6.0 site is built with the dependencies installed here, so they must be the ones it
// was released with. A release bump changes this project's own version only (#141).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lockedDependencies } from '../../scripts/locked-dependencies.ts';

// The v0.6.0 release commit, as in tests/previous-release.ts (which only loads under Node).
const PREVIOUS_COMMIT = 'b1451942a6d9415b777b87a3d1322330d928ad01';

const lock = (version: string, dependency: string) =>
  JSON.stringify({
    version,
    packages: {
      '': { name: 'friendlygames', version, dependencies: { react: '^19.0.0' } },
      'node_modules/react': { version: dependency },
    },
  });

describe('comparing a release’s lockfile with the one installed', () => {
  it('ignores this project’s own version', () => {
    expect(lockedDependencies(lock('0.7.0', '19.2.0'))).toBe(lockedDependencies(lock('0.6.0', '19.2.0')));
  });

  it('sees a dependency at another version', () => {
    expect(lockedDependencies(lock('0.6.0', '19.2.1'))).not.toBe(lockedDependencies(lock('0.6.0', '19.2.0')));
  });

  it('sees a changed dependency range of the project itself', () => {
    const other = JSON.parse(lock('0.6.0', '19.2.0')) as { packages: Record<string, { dependencies?: Record<string, string> }> };
    other.packages[''].dependencies = { react: '^20.0.0' };
    expect(lockedDependencies(JSON.stringify(other))).not.toBe(lockedDependencies(lock('0.6.0', '19.2.0')));
  });

  it('finds the previous release’s dependencies installed here', () => {
    let released: string;
    try {
      released = execFileSync('git', ['show', `${PREVIOUS_COMMIT}:package-lock.json`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return; // a shallow clone without that commit: the browser job fetches it and checks there
    }
    expect(lockedDependencies(readFileSync('package-lock.json', 'utf8'))).toBe(lockedDependencies(released));
  });
});
