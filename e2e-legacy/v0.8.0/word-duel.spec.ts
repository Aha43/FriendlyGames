// The real v0.8.0 site (built from the release commit) against this backend (#176): what a tab
// that was never reloaded does once Word duels exist. It knows chess, Fischer Random and Yatzy
// and has never heard of the new type. Throwaway players on the local stack only.
//
// Checked on what the released page shows and on every answer the backend sent it, as bytes.
import type { Page } from '@playwright/test';
import postgres from 'postgres';
import { API_URL, expect, lobbyLoaded, ongoingGame, openLobby, openTable, showGame, startGame, test, uniqueName } from '../../e2e/fixtures';

const DB_URL = process.env.FG_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';
for (const address of [API_URL, DB_URL]) {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address).hostname)) throw new Error('The v0.8.0 compatibility check only runs against a local backend.');
}
const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
test.afterAll(async () => {
  await sql.end();
});

/** What the v0.8.0 site declares on every request, and what a site that knows Word duel does. */
const V08 = '?types=chess,chess960,yatzy&contract=3';
const DUEL = '?types=chess,chess960,yatzy,wordduel&contract=3';
const RELOAD = 'This game needs a newer version of FriendlyGames. Reload the page to update.';
/** Anything that would be a duel showing through: the type's ID, its name, or one of its words. */
const LEAK = /wordduel|word duel|QUILT|FJORD|WHISK|KNACK|GLYPH/i;

type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Player {
  name: string;
  email: string;
  identity: { playerId: string; displayName: string; credential: string };
}

async function enter(api: Api, base: string, run: string): Promise<Player> {
  const displayName = uniqueName(base);
  const email = `${base.toLowerCase()}-${run}@example.test`;
  const entered = await api('POST', '/players', { data: { email, displayName }, expect: 201 });
  return { name: displayName, email, identity: { playerId: entered.player.id, displayName, credential: entered.deviceCredential } };
}
async function befriend(api: Api, a: Player, b: Player) {
  const link = await api('POST', '/friend-invitations', { credential: a.identity.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
  await api('POST', '/friend-invitations/accept', { credential: b.identity.credential, data: { token: link.invitation.token }, expect: 200 });
}
/** A challenge by player ID, as the site of `query` would send it; answers its ID. */
async function challenge(api: Api, query: string, host: Player, guest: Player, data: Record<string, unknown>) {
  const made = await api('POST', `/challenges${query}`, { credential: host.identity.credential, data: { requestId: crypto.randomUUID(), friendPlayerId: guest.identity.playerId, ...data }, expect: 201 });
  return made.challenge.id as string;
}
const accept = async (api: Api, query: string, guest: Player, id: string) =>
  (await api('POST', `/challenges/${id}/accept${query}`, { credential: guest.identity.credential, expect: 200 })).game.id as string;
const duelAction = (api: Api, who: Player, gameId: string, action: Record<string, unknown>) =>
  api('POST', `/games/${gameId}/actions${DUEL}`, { credential: who.identity.credential, data: { requestId: crypto.randomUUID(), action }, expect: 200 });
/** A duel between two players with both words locked: the host's word first. */
async function duel(api: Api, host: Player, guest: Player, words: [string, string]) {
  const id = await accept(api, DUEL, guest, await challenge(api, DUEL, host, guest, { type: 'wordduel', language: 'en' }));
  await duelAction(api, host, id, { type: 'word', word: words[0] });
  await duelAction(api, guest, id, { type: 'word', word: words[1] });
  return id;
}
const saved = async (gameId: string) => (await sql`select g::text as row, (select count(*)::int from game_actions a where a.game_id = g.id) as actions from games g where g.id = ${gameId}`)[0];

/**
 * Every answer the backend gives this page about a player or a game, as text, and every address
 * the page asks. The one answer left out is `GET /contract`: public, the same for everyone, and
 * the place where the backend says it knows Word duel (`wordDuel: true`), which this site does
 * not read.
 */
function listen(page: Page) {
  const answers: string[] = [];
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/game-api/')) asked.push(request.url());
  });
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (!path.includes('/game-api/') || path.endsWith('/contract') || response.request().method() === 'OPTIONS') return;
    void response.text().then(
      (body) => answers.push(body),
      () => undefined,
    );
  });
  return { answers, asked };
}

test('v0.8.0 beside Word duels: its own games play on, it is sent nothing of a duel and shows none, and a duel opened by its address says to reload', async ({ openContext, api }) => {
  test.slow();
  const run = `${Date.now()}`;
  const [arne, harald, ingrid] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run), await enter(api, 'Ingrid', run)];
  await befriend(api, arne, harald);
  await befriend(api, ingrid, arne);
  // A chess game the v0.8.0 site started (Arne plays White), and a Fischer Random challenge declined.
  const chess = await accept(api, V08, harald, await challenge(api, V08, arne, harald, { type: 'chess' }));
  const declinedChess = await challenge(api, V08, arne, harald, { type: 'chess960' });
  await api('POST', `/challenges/${declinedChess}/decline${V08}`, { credential: harald.identity.credential, data: { preset: 'no_time' }, expect: 200 });
  // What the site has never heard of: a duel under way with Harald, a finished one and a
  // challenge to one with Ingrid, a declined one (a notice for Arne), and one waiting for his answer.
  const running = await duel(api, arne, harald, ['QUILT', 'FJORD']);
  await duelAction(api, arne, running, { type: 'guess', word: 'WHISK', attempt: 1 });
  const finished = await duel(api, ingrid, arne, ['KNACK', 'GLYPH']);
  await duelAction(api, ingrid, finished, { type: 'resign' });
  const declinedDuel = await challenge(api, DUEL, arne, ingrid, { type: 'wordduel', language: 'no' });
  await api('POST', `/challenges/${declinedDuel}/decline${DUEL}`, { credential: ingrid.identity.credential, data: {}, expect: 200 });
  const incoming = await challenge(api, DUEL, harald, arne, { type: 'wordduel', language: 'en' });
  const before = await saved(running);

  const page = await (await openContext('arne', arne.identity)).newPage();
  const { answers, asked } = listen(page);
  await openLobby(page);
  // This is the released site, and it declares what it was released knowing.
  await expect(page.getByRole('contentinfo')).toContainText('v0.8.0 · Build efe16b7');
  expect(asked.length).toBeGreaterThan(3);
  for (const url of asked.filter((u) => !new URL(u).pathname.endsWith('/contract'))) expect(url).toContain('types=chess,chess960,yatzy&contract=3');
  for (const url of asked) expect(url).not.toContain('wordduel');

  // Its own game is there; neither duel is, in any view, nor the challenge to one.
  await showGame(page, ongoingGame(page, chess));
  for (const tab of ['Needs you', 'Waiting', 'Finished']) {
    await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
    for (const id of [running, finished]) await expect(page.locator(`a[href="#/game/${id}"]`)).toHaveCount(0);
    await expect(page.locator(`[href*="${incoming}"]`)).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(LEAK);
  }
  // The notice it understands is shown; the one about a duel is not, and is still there for a site that knows it.
  const news = page.getByRole('list', { name: 'News about your challenges' });
  await expect(news.getByRole('listitem')).toHaveCount(1);
  await expect(news.getByRole('listitem')).toContainText(`${harald.name} declined the Fischer Random challenge`);
  const kept = await api('GET', `/notices${DUEL}`, { credential: arne.identity.credential, expect: 200 });
  expect(kept.notices.map((n: { type: string }) => n.type).sort()).toEqual(['chess960', 'wordduel']);
  // Someone met in duels can be played with, like anyone else.
  // The released site knows no Undo choice (#191): there is none to turn off.
  await startGame(page, { undo: 'as offered' });
  await expect(page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name: ingrid.name, exact: true })).toBeVisible();
  await expect(page.locator('main')).not.toContainText(LEAK);

  // Its chess game plays on.
  await openTable(page, `/#/game/${chess}`);
  await page.locator('[data-square="e2"]').click();
  await page.locator('[data-square="e4"]').click();
  await expect(page.locator('[data-square="e4"]')).toHaveAccessibleName('e4, white pawn');
  await expect.poll(async () => (await api('GET', `/games/${chess}${V08}`, { credential: harald.identity.credential, expect: 200 })).game.moveCount).toBe(1);

  // A duel opened by its address (an old bookmark of a newer tab): the message as written, and nothing else of it.
  for (const id of [running, finished]) {
    await page.goto(`/#/game/${id}`);
    await expect(page.locator('main')).toContainText(RELOAD);
    await expect(page.locator('main')).not.toContainText(LEAK);
  }

  // Every answer this page was given, as sent: nothing of a duel in any of them.
  await page.goto('/');
  await lobbyLoaded(page);
  expect(answers.length).toBeGreaterThan(10);
  for (const body of answers) expect(body).not.toMatch(LEAK);
  expect(answers.filter((body) => body.includes('unsupported_game')).length).toBeGreaterThanOrEqual(2);
  // And nothing it did touched the duel.
  expect(await saved(running)).toEqual(before);
});

test('v0.8.0 and deleting a profile while a duel is under way: the page says it could not check and can delete nothing; with the duel over it deletes as released', async ({ openContext, api }) => {
  test.slow();
  const run = `${Date.now()}`;
  const [arne, harald] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run)];
  await befriend(api, arne, harald);
  const chess = await accept(api, V08, harald, await challenge(api, V08, arne, harald, { type: 'chess' }));
  const running = await duel(api, harald, arne, ['QUILT', 'FJORD']);
  const everything = async () =>
    (await sql`
      select (select p::text from players p where id = ${arne.identity.playerId}) as player,
             (select count(*)::int from player_credentials where player_id = ${arne.identity.playerId}) as credentials,
             (select count(*)::int from player_connections where player_low = ${arne.identity.playerId} or player_high = ${arne.identity.playerId}) as friends,
             (select string_agg(g::text, '|' order by id) from games g where id in (${chess}, ${running})) as games`)[0];
  const before = await everything();

  const page = await (await openContext('arne', arne.identity)).newPage();
  const { answers } = listen(page);
  await openLobby(page);
  await expect(page.getByRole('contentinfo')).toContainText('v0.8.0 · Build efe16b7');
  await page.getByRole('button', { name: `Your details, ${arne.name}` }).click();
  await page.getByRole('button', { name: 'Delete profile…' }).click();
  const dialog = page.getByRole('dialog', { name: `Delete your profile, ${arne.name}?` });
  // The released page's own words for a check that was refused. It names no game and no type,
  // shows no effect it could then carry out, and offers nothing to confirm.
  await expect(dialog).toContainText('Couldn’t check what this would do, so nothing can be deleted yet.');
  await expect(dialog.getByLabel('Type your email to confirm')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Delete my profile' })).toBeDisabled();
  await expect(dialog).not.toContainText(LEAK);
  await expect(dialog).not.toContainText('You resign');
  // Asking again gets the same answer: nothing is hidden the second time.
  await dialog.getByRole('button', { name: 'Check again' }).click();
  await expect(dialog).toContainText('Couldn’t check what this would do, so nothing can be deleted yet.');
  await expect(dialog.getByRole('button', { name: 'Delete my profile' })).toBeDisabled();
  const refusals = answers.filter((body) => body.includes('"unsupported_game"'));
  expect(refusals.length).toBeGreaterThanOrEqual(2);
  for (const body of refusals) expect(JSON.parse(body)).toEqual({ error: { code: 'unsupported_game', message: RELOAD } });
  // Nothing was deleted, resigned or signed out: not the chess game either.
  expect(await everything()).toEqual(before);
  expect((await api('GET', `/me${V08}`, { credential: arne.identity.credential, expect: 200 })).player.email).toBe(arne.email);

  // Harald resigns the duel. Now the same page checks, shows what it knows, and deletes.
  await api('POST', `/games/${running}/actions${DUEL}`, { credential: harald.identity.credential, data: { requestId: crypto.randomUUID(), action: { type: 'resign' } }, expect: 200 });
  await dialog.getByRole('button', { name: 'Check again' }).click();
  await expect(dialog).toContainText(`You resign your Chess game with ${harald.name}: ${harald.name} wins by resignation.`);
  await expect(dialog).not.toContainText(LEAK);
  await dialog.getByLabel('Type your email to confirm').fill(arne.email);
  await dialog.getByRole('button', { name: 'Delete my profile' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => (await sql`select deleted_at is not null as gone from players where id = ${arne.identity.playerId}`)[0].gone).toBe(true);
  // The chess game was resigned as the page said; the finished duel is kept as it ended.
  expect((await api('GET', `/games/${chess}${V08}`, { credential: harald.identity.credential, expect: 200 })).game).toMatchObject({ status: 'finished', result: 'black', termination: 'resignation' });
  const kept = (await api('GET', `/games/${running}${DUEL}`, { credential: harald.identity.credential, expect: 200 })).game;
  expect(kept).toMatchObject({ status: 'finished', result: 'p2', termination: 'resignation', players: { p2: { displayName: 'Deleted player', deleted: true } } });
  expect(answers.length).toBeGreaterThan(5);
  for (const body of answers) expect(body).not.toMatch(LEAK);
});
