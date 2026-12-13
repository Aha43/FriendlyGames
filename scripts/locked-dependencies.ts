// What a lockfile says is installed, for comparing a release's lockfile with the current one.
type Lockfile = { packages: Record<string, Record<string, unknown>> };

/**
 * The installed dependencies a lockfile describes, without this project's own version: a release
 * bump changes that number and no dependency (#141).
 */
export function lockedDependencies(lockfile: string): string {
  const { packages } = JSON.parse(lockfile) as Lockfile;
  const root = { ...packages[''] };
  delete root.version;
  return JSON.stringify({ ...packages, '': root });
}
