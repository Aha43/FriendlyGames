// @vitest-environment node
// make cutover-challenges (#133) with a stub `supabase` CLI: it shows the state, changes it only
// when asked, proves the change by reading again, and touches nothing when anything is unclear.
// The statements themselves run on real Postgres in tests/backend/migrations/cutover.test.ts.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeState, stateOf } from '../../scripts/cutover-challenges';

const ROOT = resolve(__dirname, '../..');

// supabase: logs every call. `db query -f <file>`: the stub keeps the switch in $STUB_STATE.
const SUPABASE = `#!/bin/sh
echo "supabase $*" >> "$STUB_LOG"
[ -n "$STUB_FAIL" ] && { echo "connection refused" >&2; exit 1; }
file=""; prev=""; for a in "$@"; do [ "$prev" = "-f" ] && file="$a"; prev="$a"; done
state=$(cat "$STUB_STATE")
case "$file" in
  *refuse.sql) [ -z "$STUB_STUCK" ] && echo refused > "$STUB_STATE"; echo '[]' ;;
  *allow.sql) [ -z "$STUB_STUCK" ] && echo allowed > "$STUB_STATE"; echo '[]' ;;
  *status.sql)
    if [ -n "$STUB_ANSWER" ]; then printf '%s' "$STUB_ANSWER"
    else printf '[{"key":"legacy_starts","value":"%s","updated_at":"2026-12-02 12:00:00+00"}]' "$state"; fi ;;
esac
`;

let repo: string;
let log: string;
let state: string;

function run(to?: string, env: Record<string, string> = {}) {
  const result = spawnSync('make', ['--no-print-directory', 'cutover-challenges', ...(to === undefined ? [] : [`TO=${to}`])], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(repo, '.stub-bin')}:${process.env.PATH}`, STUB_LOG: log, STUB_STATE: state, ...env },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
  return { status: result.status, out: `${result.stdout}${result.stderr}`, calls, state: readFileSync(state, 'utf8').trim() };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'fg-cutover-'));
  log = join(repo, '.stub-log');
  state = join(repo, '.stub-state');
  writeFileSync(state, 'allowed\n');
  mkdirSync(join(repo, '.stub-bin'));
  writeFileSync(join(repo, '.stub-bin', 'supabase'), SUPABASE);
  chmodSync(join(repo, '.stub-bin', 'supabase'), 0o755);
  copyFileSync(join(ROOT, 'Makefile'), join(repo, 'Makefile'));
  mkdirSync(join(repo, 'scripts'));
  copyFileSync(join(ROOT, 'scripts/cutover-challenges.ts'), join(repo, 'scripts/cutover-challenges.ts'));
  for (const name of ['status', 'refuse', 'allow']) copyFileSync(join(ROOT, `scripts/cutover-${name}.sql`), join(repo, `scripts/cutover-${name}.sql`));
  mkdirSync(join(repo, 'supabase/.temp'), { recursive: true });
  writeFileSync(join(repo, 'supabase/.temp/project-ref'), 'abcdefghijklmnopqrst\n');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const QUERY = (file: string) => `supabase db query --linked --agent no -o json -f scripts/cutover-${file}.sql`;

describe('make cutover-challenges', () => {
  it('with no TO only shows the state', () => {
    const shown = run();
    expect(shown.status).toBe(0);
    expect(shown.out).toContain('Project abcdefghijklmnopqrst: legacy starts are allowed');
    expect(shown.out).toContain('Nothing changed.');
    expect(shown.calls).toEqual([QUERY('status')]);
    expect(shown.state).toBe('allowed');
  });

  it('TO=refused cuts over, reads the state again as proof, and says to record it', () => {
    const cut = run('refused');
    expect(cut.status).toBe(0);
    expect(cut.calls).toEqual([QUERY('status'), QUERY('refuse'), QUERY('status')]);
    expect(cut.state).toBe('refused');
    expect(cut.out).toMatch(/legacy starts are allowed[\s\S]*Now REFUSED[\s\S]*Record this in docs\/deployment\.md/);
    // Again: already so, and nothing is run but the read.
    const again = run('refused');
    expect(again.status).toBe(0);
    expect(again.out).toContain('Already refused. Nothing changed.');
    expect(again.calls.slice(3)).toEqual([QUERY('status')]);
  });

  it('TO=allowed undoes it', () => {
    writeFileSync(state, 'refused\n');
    const undone = run('allowed');
    expect(undone.status).toBe(0);
    expect(undone.calls).toEqual([QUERY('status'), QUERY('allow'), QUERY('status')]);
    expect(undone.state).toBe('allowed');
    expect(undone.out).toContain('Now allowed');
  });

  it('changes nothing for an unknown TO, without a linked project, or when the CLI fails', () => {
    for (const to of ['yes', 'refuse', 'REFUSED', '1']) {
      const wrong = run(to);
      expect(wrong.status).not.toBe(0);
      expect(wrong.out).toContain('TO must be "refused" or "allowed"');
      expect(wrong.calls).toEqual([]);
    }
    rmSync(join(repo, 'supabase/.temp/project-ref'));
    const unlinked = run('refused');
    expect(unlinked.status).not.toBe(0);
    expect(unlinked.out).toContain('not linked');
    expect(unlinked.calls).toEqual([]);
    writeFileSync(join(repo, 'supabase/.temp/project-ref'), 'abcdefghijklmnopqrst\n');
    const down = run('refused', { STUB_FAIL: '1' });
    expect(down.status).not.toBe(0);
    expect(down.out).toContain('Cutover not done: the statement failed: connection refused');
    expect(down.state).toBe('allowed');
  });

  it('never reports a cutover the database does not confirm, and never guesses from an odd answer', () => {
    const stuck = run('refused', { STUB_STUCK: '1' });
    expect(stuck.status).not.toBe(0);
    expect(stuck.out).toContain('the switch still reads "allowed"');
    expect(stuck.out).not.toContain('Now REFUSED');
    for (const answer of ['[]', 'not json', '[{"key":"legacy_starts","value":"maybe"}]', '[{"key":"other","value":"refused"}]', '{"rows":[]}', '[{"key":"legacy_starts","value":"refused"},{"key":"legacy_starts","value":"allowed"}]']) {
      rmSync(log, { force: true });
      const odd = run('refused', { STUB_ANSWER: answer });
      expect(odd.status, answer).not.toBe(0);
      expect(odd.calls, answer).toEqual([QUERY('status')]); // read only: no statement was run
      expect(odd.state).toBe('allowed');
    }
  });

  it('reads the switch from either shape the CLI prints', () => {
    expect(stateOf('[{"key":"legacy_starts","value":"refused","updated_at":"t"}]')).toEqual({ value: 'refused', updatedAt: 't' });
    expect(stateOf('{"rows":[{"key":"legacy_starts","value":"allowed"}]}')).toEqual({ value: 'allowed', updatedAt: 'unknown time' });
    expect(describeState('refused')).toContain('REFUSED');
    expect(describeState('allowed')).toContain('allowed');
  });

  it('is in no other target: nothing reaches the switch by way of verify, deploy or release', () => {
    const makefile = readFileSync(join(ROOT, 'Makefile'), 'utf8');
    expect(makefile.match(/cutover-challenges\.ts/g)).toHaveLength(1);
    expect(makefile).not.toMatch(/\$\(MAKE\) cutover-challenges|make cutover-challenges\s*$/m);
    for (const script of ['scripts/deploy-backend.sh', 'scripts/release.ts', 'scripts/backup-production.sh']) {
      expect(readFileSync(join(ROOT, script), 'utf8')).not.toMatch(/cutover|api_settings|legacy_starts/);
    }
    // The migration writes "allowed" and nothing else ever writes the switch but these two files.
    const migration = readFileSync(join(ROOT, 'supabase/migrations/20261202120000_challenges.sql'), 'utf8');
    expect(migration).toContain("values ('legacy_starts', 'allowed')");
    expect(migration).not.toMatch(/insert into public\.api_settings[^;]*'refused'/i);
    expect(migration).not.toMatch(/^\s*update\s+public\.api_settings/im);
    // The function only ever reads it.
    for (const file of ['api.ts', 'challenges.ts']) {
      expect(readFileSync(join(ROOT, 'supabase/functions/game-api', file), 'utf8')).not.toMatch(/(insert into|update|delete from)\s+(public\.)?api_settings/i);
    }
  });
});
