// Earlier releases, for the mixed-version tests (#133, #176): the backend function and the site
// exactly as released, taken from git by commit, never imitated. Each release has its own two
// commits and its own directories under `.cache/`, so that neither is ever built or loaded from
// the other's files.
//
// - v0.6.0: the site and backend that were live when challenges were added.
// - v0.8.0: the last release before Word duel. Its site is the tagged commit; the backend that
//   was live with it is `4317032`, the function the tag still contains unchanged (checked in
//   tests/tooling/previous-site.test.ts).
// - v0.9.0: the last release before statements (#188). Its site is the tagged commit; the
//   backend that was live with it is `a5faad9`, whose function the tag contains unchanged.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RELEASES = {
  'v0.6.0': { site: 'b1451942a6d9415b777b87a3d1322330d928ad01', backend: 'b1451942a6d9415b777b87a3d1322330d928ad01' },
  'v0.8.0': { site: 'efe16b762ed330b143e96dc84984b648265da29d', backend: '43170320264b56154a3716cb74bf8cabf7ddb6aa' },
  'v0.9.0': { site: 'eae251060ec0be2138fbf7e39454c541fec7ecb7', backend: 'a5faad924abaa28844f9988fd0a73dc02e6c9d10' },
} as const;
export type Release = keyof typeof RELEASES;
export type ReleasePart = keyof (typeof RELEASES)[Release];
export const isRelease = (value: unknown): value is Release => typeof value === 'string' && Object.hasOwn(RELEASES, value);

/** The release the first mixed-version tests were written for (#133). */
export const PREVIOUS_VERSION = 'v0.6.0';
/** The commit of the v0.6.0 tag: the release commit, and the backend that was live. */
export const PREVIOUS_COMMIT = RELEASES[PREVIOUS_VERSION].site;

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// A release's archive is larger than Node's default megabyte of output (v0.8.0's site is).
const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });

/** Where one part of one release is kept: `.cache/<version>/<site|backend>/`. */
export const releaseDirectory = (version: Release, part: ReleasePart) => resolve(ROOT, '.cache', version, part);

/** A release's files, extracted once from that part's own commit. `paths` are repository paths. */
export function extractRelease(version: Release, part: ReleasePart, paths: string[]): string {
  const commit = RELEASES[version][part];
  const target = releaseDirectory(version, part);
  // The commit is part of the marker: files extracted from another commit are never reused.
  const marker = resolve(target, `.extracted-${commit.slice(0, 12)}-${paths.join('+').replaceAll('/', '_')}`);
  if (existsSync(marker)) return target;
  try {
    git('cat-file', '-e', `${commit}^{commit}`);
  } catch {
    // A shallow clone (CI) does not have it: fetch that one commit.
    try {
      git('fetch', '--quiet', '--depth', '1', 'origin', commit);
    } catch {
      throw new Error(`The ${version} ${part} commit ${commit.slice(0, 7)} is not in this clone and could not be fetched. Run: git fetch origin ${commit}`);
    }
  }
  mkdirSync(target, { recursive: true });
  for (const path of paths) rmSync(resolve(target, path), { recursive: true, force: true });
  const archive = git('archive', commit, ...paths);
  execFileSync('tar', ['-x', '-C', target], { input: archive });
  execFileSync('touch', [marker]);
  return target;
}

/** `handleRequest` of the function that was live with a release, loaded from its own files. */
export async function releaseFunction(version: Release) {
  const root = extractRelease(version, 'backend', ['supabase/functions']);
  const module = (await import(/* @vite-ignore */ resolve(root, 'supabase/functions/game-api/api.ts'))) as typeof import('../supabase/functions/game-api/api');
  return module.handleRequest;
}

/** `handleRequest` of the v0.6.0 function. */
export const previousFunction = () => releaseFunction(PREVIOUS_VERSION);
