// make cutover-challenges (#133): the owner's switch between "legacy immediate starts allowed"
// and "refused". Run deliberately, after the site that uses challenges is live.
//
//   make cutover-challenges              show the current state; changes nothing
//   make cutover-challenges TO=refused   refuse new legacy starts (the cutover)
//   make cutover-challenges TO=allowed   allow them again (undo)
//
// It runs one statement (scripts/cutover-*.sql) on the LINKED project through
// `supabase db query --linked` (the owner's `supabase login`; no password or secret is read,
// passed or printed), and prints the state before and after. Nothing else is touched: no game,
// player or challenge. A migration, a deploy or a client can never flip this switch.
//
// Exit 0 when the state is as asked (or was shown); 2 when it could not be read or changed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

export type State = 'allowed' | 'refused';
export class CutoverError extends Error {}

/** The switch's state from `supabase db query -o json`: exactly one row, or it is not an answer. */
export function stateOf(output: string): { value: State; updatedAt: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new CutoverError('the answer was not JSON');
  }
  const rows = Array.isArray(parsed) ? parsed : (parsed as { rows?: unknown })?.rows;
  if (!Array.isArray(rows) || rows.length !== 1) throw new CutoverError('the switch was not found (is the challenge migration applied?)');
  const row = rows[0] as { key?: unknown; value?: unknown; updated_at?: unknown };
  if (row.key !== 'legacy_starts' || (row.value !== 'allowed' && row.value !== 'refused')) throw new CutoverError('the switch had an unexpected value');
  return { value: row.value, updatedAt: typeof row.updated_at === 'string' ? row.updated_at : 'unknown time' };
}

export const describeState = (state: State) =>
  state === 'refused'
    ? 'REFUSED: a game can only be started through a challenge; old tabs are told to reload'
    : 'allowed: games can still be started the old way, without acceptance';

function query(file: string): string {
  const run = spawnSync('supabase', ['db', 'query', '--linked', '--agent', 'no', '-o', 'json', '-f', file], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (run.error) throw new CutoverError(`the Supabase CLI could not be run (${run.error.message})`);
  if (run.status !== 0) throw new CutoverError(`the statement failed: ${(run.stderr || run.stdout).trim().split('\n').slice(-3).join(' ')}`);
  return run.stdout;
}

export function main(to: string | undefined, say: (line: string) => void = console.log): number {
  const fail = (why: string) => {
    console.error(`Cutover not done: ${why}. Nothing else was changed.`);
    return 2;
  };
  if (to !== undefined && to !== '' && to !== 'refused' && to !== 'allowed') return fail(`TO must be "refused" or "allowed", not "${to}"`);
  if (!existsSync('supabase/.temp/project-ref')) return fail("not linked: run 'supabase link --project-ref <ref>' first");
  const ref = readFileSync('supabase/.temp/project-ref', 'utf8').trim();
  try {
    const before = stateOf(query('scripts/cutover-status.sql'));
    say(`Project ${ref}: legacy starts are ${describeState(before.value)} (since ${before.updatedAt}).`);
    if (!to) {
      say('Nothing changed. To change it: make cutover-challenges TO=refused   or   TO=allowed');
      return 0;
    }
    if (before.value === to) {
      say(`Already ${to}. Nothing changed.`);
      return 0;
    }
    // The update returns its row; the state is then read again, on its own, as the proof.
    query(to === 'refused' ? 'scripts/cutover-refuse.sql' : 'scripts/cutover-allow.sql');
    const after = stateOf(query('scripts/cutover-status.sql'));
    if (after.value !== to) return fail(`the switch still reads "${after.value}"`);
    say(`Now ${describeState(after.value)} (since ${after.updatedAt}).`);
    say('Record this in docs/deployment.md with the time above and the site and backend commits (make prod-status).');
    return 0;
  } catch (e) {
    if (e instanceof CutoverError) return fail(e.message);
    throw e;
  }
}

if (process.argv[1]?.endsWith('cutover-challenges.ts')) process.exit(main(process.env.TO));
