// Shared set-up for the profile-deletion tests (#137). Disposable players only.
import { call, db, newPlayer, randomUUID, setupFailure, type TestPlayer } from './client';
import { connect, get, post } from './challenge-kit';

export { connect, get, post };
/** The current site: every game type, contract level 3. */
export const N = '?types=chess,chess960,yatzy&contract=3';
export const sql = db();

/** A second (third, …) browser of the same player: entering the email again. */
export async function anotherDevice(player: TestPlayer): Promise<TestPlayer> {
  const entered = await call('POST', '/players', { body: { email: player.email } });
  if (entered.status !== 200) throw setupFailure('enterEmail', entered);
  return { ...player, credential: entered.body.deviceCredential };
}

export const preview = async (player: TestPlayer) => {
  const answer = await get(player, `/profile/deletion${N}`);
  if (answer.status !== 200) throw setupFailure('previewProfileDeletion', answer);
  return answer.body.deletion as { impact: any; impactToken: string; irreversible: true };
};

/** The confirmed deletion as the site sends it: the preview's token and the typed email. */
export const deletion = async (player: TestPlayer, overrides: Record<string, unknown> = {}) => ({
  requestId: randomUUID(),
  email: player.email,
  impactToken: (await preview(player)).impactToken,
  ...overrides,
});

export async function deleteProfile(player: TestPlayer) {
  const answer = await post(player, `/profile/deletion${N}`, await deletion(player));
  if (answer.status !== 200 || answer.body.deleted !== true) throw setupFailure('deleteProfile', answer);
}

export const act = (p: TestPlayer, gameId: string, revision: number, action: unknown) =>
  post(p, `/games/${gameId}/actions${N}`, { requestId: randomUUID(), expectedRevision: revision, action });
export const gameOf = async (p: TestPlayer, gameId: string) => (await get(p, `/games/${gameId}${N}`)).body.game;

/** A legacy game by email (as a site from before challenges made it), joined by the guest. */
export async function legacyGame(host: TestPlayer, guest: TestPlayer, type = 'chess') {
  const created = await post(host, `/games${N}`, { friendEmail: guest.email, type, requestId: randomUUID() });
  if (created.status !== 201) throw setupFailure('createGame', created);
  const joined = await post(guest, `/invitations/redeem${N}`, { token: created.body.invitation.token });
  if (joined.status !== 200) throw setupFailure('redeem', joined);
  return joined.body.game as { id: string; revision: number };
}

/** A Yatzy table, seated at once (the legacy start, still allowed locally). */
export async function yatzyTable(host: TestPlayer, guests: TestPlayer[], mode = 'free') {
  const made = await post(host, `/games${N}`, { type: 'yatzy', mode, friendPlayerIds: guests.map((g) => g.id), requestId: randomUUID() });
  if (made.status !== 201) throw setupFailure('createTable', made);
  return made.body.game as { id: string; revision: number };
}

/** Every row of every table as text, to look for something that must not be there. */
export async function everywhere(needle: string): Promise<string[]> {
  const tables = await sql<{ table_name: string }[]>`
    select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`;
  const found: string[] = [];
  for (const { table_name } of tables) {
    const [{ n }] = await sql`select count(*)::int as n from ${sql(table_name)} t where position(lower(${needle}) in lower(t::text)) > 0`;
    if (n > 0) found.push(table_name);
  }
  return found;
}

/** A fingerprint of everything stored about some players and their games: unchanged means untouched. */
export async function fingerprint(playerIds: string[]) {
  const [row] = await sql`
    select md5(coalesce((select string_agg(p::text, '|' order by p.id) from players p where p.id = any(${playerIds}::uuid[])), '')) as players,
           md5(coalesce((select string_agg(c::text, '|' order by c.player_id) from player_contacts c where c.player_id = any(${playerIds}::uuid[])), '')) as contacts,
           md5(coalesce((select string_agg(c::text, '|' order by c.credential_hash) from player_credentials c where c.player_id = any(${playerIds}::uuid[])), '')) as credentials,
           md5(coalesce((select string_agg(g::text, '|' order by g.id) from games g
                          where not exists (select 1 from game_participants x where x.game_id = g.id and x.player_id <> all(${playerIds}::uuid[]))), '')) as games,
           md5(coalesce((select string_agg(a::text, '|' order by a.game_id, a.revision) from game_actions a where a.player_id = any(${playerIds}::uuid[])), '')) as actions,
           md5(coalesce((select string_agg(c::text, '|' order by c.player_low, c.player_high) from player_connections c
                          where c.player_low = any(${playerIds}::uuid[]) and c.player_high = any(${playerIds}::uuid[])), '')) as connections`;
  return row;
}

export { newPlayer, randomUUID, call, type TestPlayer };
