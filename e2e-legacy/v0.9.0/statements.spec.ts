// The real v0.9.0 site (built from the release commit) against this backend (#188): what a tab
// that was never reloaded does once statements exist. It has never heard of them. Throwaway
// players and made-up phrases on the local stack only.
//
// Checked on what the released page shows, on every address it asks and every answer the backend
// sent it, as bytes, and on what the database holds after the page has deleted a game and a profile.
import type { Page } from '@playwright/test';
import postgres from 'postgres';
import { API_URL, expect, lobbyLoaded, openLobby, openSection, openTable, test, uniqueName } from '../../e2e/fixtures';

const DB_URL = process.env.FG_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';
for (const address of [API_URL, DB_URL]) {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address).hostname)) throw new Error('The v0.9.0 compatibility check only runs against a local backend.');
}
const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
test.afterAll(async () => {
  await sql.end();
});

/** What the v0.9.0 site declares on every request, and what a site that asks for statements adds. */
const V09 = '?types=chess,chess960,yatzy,wordduel&contract=3';
const ASKING = `${V09}&statements=1`;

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
/** A chess game started by challenge, as the v0.9.0 site starts one: the host plays White. */
async function chess(api: Api, host: Player, guest: Player) {
  const made = await api('POST', `/challenges${V09}`, { credential: host.identity.credential, data: { requestId: crypto.randomUUID(), type: 'chess', friendPlayerId: guest.identity.playerId }, expect: 201 });
  return (await api('POST', `/challenges/${made.challenge.id}/accept${V09}`, { credential: guest.identity.credential, expect: 200 })).game.id as string;
}
/** A statement published the way a newer site would. */
async function say(api: Api, who: Player, gameId: string, text: string) {
  const now = await api('GET', `/games/${gameId}${ASKING}`, { credential: who.identity.credential, expect: 200 });
  await api('POST', `/games/${gameId}/statement${ASKING}`, {
    credential: who.identity.credential,
    data: { requestId: crypto.randomUUID(), expectedVersion: now.statements.you.version, op: 'publish', text },
    expect: 200,
  });
}
const statementRows = (where: { game?: string; player?: string }) =>
  sql`select player_id from game_statements where (${where.game ?? null}::uuid is null or game_id = ${where.game ?? null}) and (${where.player ?? null}::uuid is null or player_id = ${where.player ?? null})`;

/**
 * Every address the page asks of the backend, and every answer it is given about a player or a
 * game, as text. The one answer left out is `GET /contract`: public, the same for everyone, and
 * the place where the backend says it has statements (`statements: true`), which this site does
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

test('v0.9.0 beside statements: it asks for none, is sent none and shows none; its games play on; the game and the profile it deletes take their statements with them', async ({ openContext, api }) => {
  test.slow();
  const run = `${Date.now()}`;
  const [arne, harald, ingrid] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run), await enter(api, 'Ingrid', run)];
  await befriend(api, arne, harald);
  await befriend(api, arne, ingrid);
  // Three games of Arne's, each with statements by both players, written by a newer site.
  const playing = await chess(api, arne, harald);
  const ending = await chess(api, arne, ingrid);
  const staying = await chess(api, ingrid, arne);
  const words = {
    arne: `Lykke til fra Arne ${run}`,
    harald: `Takk fra Harald ${run}`,
    ingrid: `Hilsen fra Ingrid ${run}`,
  };
  const LEAK = new RegExp(`statement|Lykke til fra Arne|Takk fra Harald|Hilsen fra Ingrid`, 'i');
  for (const game of [playing, ending, staying]) await say(api, arne, game, words.arne);
  await say(api, harald, playing, words.harald);
  for (const game of [ending, staying]) await say(api, ingrid, game, words.ingrid);
  expect(await statementRows({})).not.toHaveLength(0);
  expect(await statementRows({ player: arne.identity.playerId })).toHaveLength(3);

  const page = await (await openContext('arne', arne.identity)).newPage();
  const { answers, asked } = listen(page);
  await openLobby(page);
  // This is the released site, and it asks as it was released asking.
  await expect(page.getByRole('contentinfo')).toContainText('v0.9.0 · Build eae2510');
  await expect(page.locator('main')).not.toContainText(LEAK);

  // Its game plays on, with statements at it.
  await openTable(page, `/#/game/${playing}`);
  await expect(page.locator('main')).not.toContainText(LEAK);
  await page.locator('[data-square="e2"]').click();
  await page.locator('[data-square="e4"]').click();
  await expect(page.locator('[data-square="e4"]')).toHaveAccessibleName('e4, white pawn');
  await expect.poll(async () => (await api('GET', `/games/${playing}${V09}`, { credential: harald.identity.credential, expect: 200 })).game.moveCount).toBe(1);
  // The move was not made stale by them, and they are as they were.
  expect((await api('GET', `/games/${playing}${ASKING}`, { credential: harald.identity.credential, expect: 200 })).statements).toMatchObject({
    you: { text: words.harald, version: 1 },
    others: [{ seat: 'white', text: words.arne }],
  });

  // A game that has ended: the released page deletes it, and the statements at it go too.
  const read = await api('GET', `/games/${ending}${V09}`, { credential: ingrid.identity.credential, expect: 200 });
  await api('POST', `/games/${ending}/actions${V09}`, { credential: ingrid.identity.credential, data: { requestId: crypto.randomUUID(), expectedRevision: read.game.revision, action: { type: 'resign' } }, expect: 200 });
  await openTable(page, `/#/game/${ending}`);
  await expect(page.locator('main')).not.toContainText(LEAK);
  await openSection(page, 'Game');
  await page.getByRole('button', { name: 'Delete game…' }).click();
  await page.getByRole('group', { name: 'Confirm deleting this game' }).getByRole('button', { name: 'Delete game', exact: true }).click();
  await lobbyLoaded(page);
  await expect.poll(async () => (await sql`select 1 from games where id = ${ending}`).length).toBe(0);
  expect(await statementRows({ game: ending })).toHaveLength(0);

  // Everything this page asked and was answered so far: no request for statements, none sent.
  expect(asked.length).toBeGreaterThan(5);
  for (const url of asked) expect(url).not.toMatch(/statement/i);
  expect(answers.length).toBeGreaterThan(5);
  for (const body of answers) expect(body).not.toMatch(LEAK);

  // The released page deletes Arne's profile. Its preview says what it always said, and the
  // database removes his statements from every game, the one Ingrid still has open included.
  await page.getByRole('button', { name: `Your details, ${arne.name}` }).click();
  await page.getByRole('button', { name: 'Delete profile…' }).click();
  const dialog = page.getByRole('dialog', { name: `Delete your profile, ${arne.name}?` });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText(LEAK);
  await dialog.getByLabel('Type your email to confirm').fill(arne.email);
  await dialog.getByRole('button', { name: 'Delete my profile' }).click();
  await expect(page.getByLabel('Your email')).toBeVisible();
  await expect.poll(async () => (await sql`select deleted_at from players where id = ${arne.identity.playerId}`)[0].deleted_at).not.toBeNull();
  expect(await statementRows({ player: arne.identity.playerId })).toHaveLength(0);
  expect(await sql`select 1 from game_statements where position(${words.arne} in text) > 0`).toHaveLength(0);
  // The others' words stand, at games that this ended.
  for (const [who, game, text] of [[harald, playing, words.harald], [ingrid, staying, words.ingrid]] as const) {
    const now = await api('GET', `/games/${game}${ASKING}`, { credential: who.identity.credential, expect: 200 });
    expect(now.game.status).toBe('finished');
    expect(now.statements).toMatchObject({ you: { text, version: 1 }, others: [], canPublish: false, canClear: true });
  }
  for (const url of asked) expect(url).not.toMatch(/statement/i);
  for (const body of answers) expect(body).not.toMatch(LEAK);
});
