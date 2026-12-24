// @vitest-environment node
// Earlier releases' sites are built with the dependencies installed here, so they must be the
// ones each was released with. A release bump changes this project's own version only (#141).
// Each release named in tests/previous-release.ts is checked on its own (#176).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lockedDependencies } from '../../scripts/locked-dependencies.ts';
import { RELEASES, releaseDirectory, type Release } from '../previous-release.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
/** Null in a shallow clone without that commit: the browser job fetches it and checks there. */
const fromGit = (...args: string[]) => {
  try {
    return git(...args);
  } catch {
    return null;
  }
};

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

  it.each(Object.keys(RELEASES) as Release[])('finds the dependencies %s was released with installed here', (version) => {
    const released = fromGit('show', `${RELEASES[version].site}:package-lock.json`);
    if (released === null) return;
    expect(lockedDependencies(readFileSync('package-lock.json', 'utf8'))).toBe(lockedDependencies(released));
  });
});

describe('the releases the mixed-version tests use', () => {
  it('are named by full commits, each release with its own', () => {
    const commits = Object.values(RELEASES).flatMap(({ site, backend }) => [site, backend]);
    for (const commit of commits) expect(commit).toMatch(/^[0-9a-f]{40}$/);
    expect(RELEASES['v0.6.0'].site).not.toBe(RELEASES['v0.8.0'].site);
    expect(RELEASES['v0.6.0'].backend).not.toBe(RELEASES['v0.8.0'].backend);
    expect(new Set(Object.values(RELEASES).map((release) => release.site)).size).toBe(Object.keys(RELEASES).length);
    expect(new Set(Object.values(RELEASES).map((release) => release.backend)).size).toBe(Object.keys(RELEASES).length);
  });

  it('keep every release and part in a directory of its own', () => {
    const directories = (Object.keys(RELEASES) as Release[]).flatMap((version) => [releaseDirectory(version, 'site'), releaseDirectory(version, 'backend')]);
    expect(new Set(directories).size).toBe(directories.length);
    for (const directory of directories) expect(directory).toMatch(/\.cache\/v0\.[689]\.0\/(site|backend)$/);
  });

  it.each(Object.keys(RELEASES) as Release[])('%s: the tag is the site commit, and its function is the backend commit’s, byte for byte', (version) => {
    const { site, backend } = RELEASES[version];
    const tagged = fromGit('rev-parse', `${version}^{commit}`);
    if (tagged !== null) expect(tagged.trim()).toBe(site);
    if (fromGit('cat-file', '-e', `${site}^{commit}`) === null || fromGit('cat-file', '-e', `${backend}^{commit}`) === null) return;
    // The function that was live with the release is the one its tag contains.
    expect(git('diff', '--stat', backend, site, '--', 'supabase/functions', 'supabase/migrations')).toBe('');
  });
});
