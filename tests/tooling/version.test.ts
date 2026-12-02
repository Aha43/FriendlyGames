// package.json is the only source of the version the site shows (#139).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const { version } = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string };

describe('the version the site shows', () => {
  it('agrees between package.json and the lockfile', () => {
    const lock = JSON.parse(readFileSync(join(process.cwd(), 'package-lock.json'), 'utf8')) as { version: string; packages: Record<string, { version: string }> };
    expect(lock.version).toBe(version);
    expect(lock.packages[''].version).toBe(version);
  });

  it('is not repeated as a constant in the site’s code', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? files(join(dir, entry.name)) : /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [join(dir, entry.name)] : [],
      );
    // A quoted version, with or without the "v": what a second source of truth would look like.
    const literal = new RegExp(`['"\`]v?${version.replaceAll('.', '\\.')}['"\`]`);
    expect(literal.test(`const VERSION = '${version}';`)).toBe(true);
    expect(files(join(process.cwd(), 'src')).filter((file) => literal.test(readFileSync(file, 'utf8')))).toEqual([]);
  });
});
