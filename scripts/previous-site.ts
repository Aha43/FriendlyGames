// Builds the previous release's site (v0.6.0) from git into .cache/, for the mixed-version
// browser check (#133): the real old client against the current backend. Its dependencies are
// the ones installed here; the build stops if the release's locked dependencies differ from these
// (this project's own version number aside).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { extractPrevious, PREVIOUS_COMMIT, PREVIOUS_VERSION } from '../tests/previous-release.ts';
import { lockedDependencies } from './locked-dependencies.ts';

const SITE = ['src', 'public', 'index.html', 'vite.config.ts', 'package.json', 'package-lock.json', 'tsconfig.json', 'supabase/functions/_shared'];
const root = extractPrevious(SITE);
const dist = resolve(root, 'dist');
const built = resolve(dist, '.built');
if (!existsSync(built)) {
  const lock = (file: string) => lockedDependencies(readFileSync(file, 'utf8'));
  if (lock(resolve(root, 'package-lock.json')) !== lock('package-lock.json')) {
    throw new Error(`${PREVIOUS_VERSION} was released with other dependencies than are installed here; build it from its own checkout instead.`);
  }
  rmSync(resolve(root, 'node_modules'), { recursive: true, force: true });
  symlinkSync(resolve('node_modules'), resolve(root, 'node_modules'), 'dir');
  rmSync(dist, { recursive: true, force: true });
  // The commit is given, as on Cloudflare: inside this clone git would name the current HEAD.
  execFileSync(resolve('node_modules/.bin/vite'), ['build'], { cwd: root, stdio: 'inherit', env: { ...process.env, WORKERS_CI_COMMIT_SHA: PREVIOUS_COMMIT, VITE_GAME_API_URL: '' } });
  execFileSync('touch', [built]);
}
console.log(`${PREVIOUS_VERSION} site built in ${dist}`);
