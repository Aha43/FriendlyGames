// Builds an earlier release's site from git into .cache/<version>/site, for the mixed-version
// browser checks (#133, #176): the real old client against the current backend. Usage:
//
//   node scripts/previous-site.ts v0.6.0
//   node scripts/previous-site.ts v0.8.0
//
// Each release is built from its own commit, in its own directory, with its own lockfile
// compared: its dependencies are the ones installed here, and the build stops if the release's
// locked dependencies differ from these (this project's own version number aside). Nothing is
// assumed about one release from the other.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { extractRelease, isRelease, RELEASES } from '../tests/previous-release.ts';
import { lockedDependencies } from './locked-dependencies.ts';

const version = process.argv[2];
if (!isRelease(version)) throw new Error(`Usage: node scripts/previous-site.ts <${Object.keys(RELEASES).join('|')}>`);
const commit = RELEASES[version].site;

const SITE = ['src', 'public', 'index.html', 'vite.config.ts', 'package.json', 'package-lock.json', 'tsconfig.json', 'supabase/functions/_shared'];
const root = extractRelease(version, 'site', SITE);
const dist = resolve(root, 'dist');
const built = resolve(dist, `.built-${commit.slice(0, 12)}`);
if (!existsSync(built)) {
  const lock = (file: string) => lockedDependencies(readFileSync(file, 'utf8'));
  if (lock(resolve(root, 'package-lock.json')) !== lock('package-lock.json')) {
    throw new Error(`${version} was released with other dependencies than are installed here; build it from its own checkout instead.`);
  }
  rmSync(resolve(root, 'node_modules'), { recursive: true, force: true });
  symlinkSync(resolve('node_modules'), resolve(root, 'node_modules'), 'dir');
  rmSync(dist, { recursive: true, force: true });
  // The commit is given, as on Cloudflare: inside this clone git would name the current HEAD.
  execFileSync(resolve('node_modules/.bin/vite'), ['build'], { cwd: root, stdio: 'inherit', env: { ...process.env, WORKERS_CI_COMMIT_SHA: commit, VITE_GAME_API_URL: '' } });
  execFileSync('touch', [built]);
}
console.log(`${version} site built in ${dist}`);
