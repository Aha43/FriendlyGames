// The previous release, for the mixed-version tests (#133): the backend function and the site
// exactly as released, taken from git, never imitated. v0.6.0 is the site and backend that were
// live when challenges were added.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PREVIOUS_VERSION = 'v0.6.0';
/** The commit of the v0.6.0 tag: the release commit, and the backend that was live. */
export const PREVIOUS_COMMIT = 'b1451942a6d9415b777b87a3d1322330d928ad01';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });

/** The release's files under `.cache/<version>/`, extracted once. `paths` are repository paths. */
export function extractPrevious(paths: string[]): string {
  const target = resolve(ROOT, '.cache', PREVIOUS_VERSION);
  const marker = resolve(target, `.extracted-${paths.join('+').replaceAll('/', '_')}`);
  if (existsSync(marker)) return target;
  try {
    git('cat-file', '-e', `${PREVIOUS_COMMIT}^{commit}`);
  } catch {
    // A shallow clone (CI) does not have it: fetch that one commit.
    try {
      git('fetch', '--quiet', '--depth', '1', 'origin', PREVIOUS_COMMIT);
    } catch {
      throw new Error(`The ${PREVIOUS_VERSION} release commit ${PREVIOUS_COMMIT.slice(0, 7)} is not in this clone and could not be fetched. Run: git fetch origin ${PREVIOUS_COMMIT}`);
    }
  }
  mkdirSync(target, { recursive: true });
  for (const path of paths) rmSync(resolve(target, path), { recursive: true, force: true });
  const archive = git('archive', PREVIOUS_COMMIT, ...paths);
  execFileSync('tar', ['-x', '-C', target], { input: archive });
  execFileSync('touch', [marker]);
  return target;
}

/** `handleRequest` of the previous release's function. */
export async function previousFunction() {
  const root = extractPrevious(['supabase/functions']);
  const module = (await import(/* @vite-ignore */ resolve(root, 'supabase/functions/game-api/api.ts'))) as typeof import('../supabase/functions/game-api/api');
  return module.handleRequest;
}
