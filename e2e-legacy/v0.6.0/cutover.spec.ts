// The real v0.6.0 site (built from the release commit) against this backend (#133): what a tab
// that was never reloaded does before and after the owner's cutover. Throwaway players on the
// local stack only; the switch is flipped with the statements `make cutover-challenges` runs
// and is always put back.
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { API_URL, expect, openTable, test, uniqueName } from '../../e2e/fixtures';
import { openLobby } from './old-site';

const DB_URL = process.env.FG_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';
// Never anything but a local stack: this spec changes a setting for every player of the backend.
for (const address of [API_URL, DB_URL]) {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address).hostname)) throw new Error('The legacy cutover check only runs against a local backend.');
}
const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
const statement = (name: string) => readFileSync(new URL(`../../scripts/cutover-${name}.sql`, import.meta.url), 'utf8');
test.afterEach(async () => {
  await sql.unsafe(statement('allow'));
});
test.afterAll(async () => {
  await sql.end();
});

const OLD = '?types=chess,chess960,yatzy';
const RELOAD = 'Starting a game has changed. Reload the page to update.';

test('v0.6.0 before the cutover works as released; after it every way of starting a game says to reload, and games go on', async ({ openContext, api }) => {
  test.slow();
  const run = `${Date.now()}`;
  const enter = async (base: string) => {
    const displayName = uniqueName(base);
    const email = `${base.toLowerCase()}-${run}@example.test`;
    const entered = await api('POST', '/players', { data: { email, displayName }, expect: 201 });
    return { name: displayName, email, identity: { playerId: entered.player.id as string, displayName, credential: entered.deviceCredential as string } };
  };
  const [arne, harald] = [await enter('Arne'), await enter('Harald')];
  // They have played before, and one game is finished: a rematch can be asked for.
  const first = await api('POST', `/games${OLD}`, { credential: arne.identity.credential, data: { friendEmail: harald.email }, expect: 201 });
  const joined = await api('POST', `/invitations/redeem${OLD}`, { credential: harald.identity.credential, data: { token: first.invitation.token }, expect: 200 });
  const resignation = { requestId: crypto.randomUUID(), expectedRevision: 0, action: { type: 'resign' } };
  await api('POST', `/games/${first.game.id}/actions${OLD}`, { credential: arne.identity.credential, data: { ...resignation, expectedRevision: joined.game.revision }, expect: 200 });
  const second = await api('POST', `/games${OLD}`, { credential: harald.identity.credential, data: { friendPlayerId: arne.identity.playerId, requestId: crypto.randomUUID() }, expect: 201 });
  await api('POST', `/games/${second.game.id}/actions${OLD}`, { credential: arne.identity.credential, data: { ...resignation, requestId: crypto.randomUUID() }, expect: 200 });

  const page = await (await openContext('arne', arne.identity)).newPage();
  await openLobby(page);
  // This is the released site: its footer names the release commit and has no version label yet.
  await expect(page.getByRole('contentinfo')).toContainText('Build b145194');
  await expect(page.getByRole('contentinfo')).not.toContainText('v0.6.0');
  // It never declares a contract level.
  const declared: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/game-api/') && /[?&]contract=/.test(request.url())) declared.push(request.url());
  });

  // Before the cutover: a direct start opens a playable game at once, as it always did.
  const picker = page.getByRole('group', { name: 'Play with' });
  await picker.getByRole('radio', { name: harald.name, exact: true }).check();
  await page.getByRole('button', { name: 'Start game' }).click();
  await openTable(page);
  await expect(page).toHaveURL(/#\/game\/[0-9a-f-]{36}$/);
  const liveGame = page.url().split('/').pop()!;
  expect((await api('GET', `/games/${liveGame}${OLD}`, { credential: harald.identity.credential, expect: 200 })).game.status).toBe('active');

  // The owner cuts over while this tab stays open.
  await sql.unsafe(statement('refuse'));
  const gamesBefore = (await api('GET', `/games${OLD}`, { credential: arne.identity.credential, expect: 200 })).games.length;

  await openLobby(page);
  // 1. Chess with someone from Play with.
  await picker.getByRole('radio', { name: harald.name, exact: true }).check();
  await page.getByRole('button', { name: 'Start game' }).click();
  await expect(page.getByRole('alert').filter({ hasText: RELOAD })).toBeVisible();
  // 2. Fischer Random by email.
  await page.getByRole('radio', { name: 'Fischer Random (Chess960)' }).check();
  await page.getByRole('radio', { name: 'Invite someone new' }).check();
  await page.getByLabel('Friend’s email').fill(`kari-${run}@example.test`);
  await page.getByRole('button', { name: 'Create game' }).click();
  await expect(page.getByRole('alert').filter({ hasText: RELOAD })).toBeVisible();
  // 3. A Yatzy table.
  await page.getByRole('radio', { name: 'Yatzy' }).check();
  await page.getByRole('checkbox', { name: harald.name, exact: true }).check();
  await page.getByRole('button', { name: 'Start Yatzy' }).click();
  await expect(page.getByRole('alert').filter({ hasText: RELOAD })).toBeVisible();
  // 4. Play again on a finished game.
  await openTable(page, `/#/game/${second.game.id}`);
  // v0.6.0 has one fixed sentence for any rematch failure, so here the old tab cannot be told to
  // reload: it is refused (nothing starts) but the wording is the old, misleading one.
  const refusal = page.waitForResponse((response) => /\/rematch(\?|$)/.test(response.url()) && response.request().method() === 'POST');
  await page.getByRole('button', { name: /^Play again/ }).click();
  expect((await refusal).status()).toBe(422);
  await expect(page.getByText('Couldn’t start a new game: the game server didn’t answer. Try again.')).toBeVisible();
  await expect(page.getByText(RELOAD)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/game/${second.game.id}$`));
  // Nothing was started by any of it.
  expect((await api('GET', `/games${OLD}`, { credential: arne.identity.credential, expect: 200 })).games).toHaveLength(gamesBefore);

  // The game started before the cutover is still played in this old tab: Arne moves, Harald sees it.
  await openTable(page, `/#/game/${liveGame}`);
  await page.locator('[data-square="e2"]').click();
  await page.locator('[data-square="e4"]').click();
  await expect.poll(async () => (await api('GET', `/games/${liveGame}${OLD}`, { credential: harald.identity.credential, expect: 200 })).game.moveCount).toBe(1);
  // The old tab still lists and opens everything, and never crashed on anything new.
  await openLobby(page);
  await expect(page.getByRole('list', { name: 'Games in progress' }).getByRole('listitem')).toHaveCount(1);
  expect(declared).toEqual([]);

  // After a reload the player has the current site; that is #134. Here: undoing the cutover lets this tab start again.
  await sql.unsafe(statement('allow'));
  await picker.getByRole('radio', { name: harald.name, exact: true }).check();
  await page.getByRole('radio', { name: 'Chess', exact: true }).check();
  await page.getByRole('button', { name: 'Start game' }).click();
  await expect(page).toHaveURL(/#\/game\/[0-9a-f-]{36}$/);
});

test('v0.6.0 does not see a challenge, and plays the game it becomes like any other', async ({ openContext, api }) => {
  const run = `${Date.now()}`;
  const enter = async (base: string) => {
    const displayName = uniqueName(base);
    const entered = await api('POST', '/players', { data: { email: `${base.toLowerCase()}-${run}@example.test`, displayName }, expect: 201 });
    return { name: displayName, identity: { playerId: entered.player.id as string, displayName, credential: entered.deviceCredential as string } };
  };
  const [host, guest] = [await enter('Ingrid'), await enter('William')];
  const link = await api('POST', '/friend-invitations', { credential: host.identity.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
  await api('POST', '/friend-invitations/accept', { credential: guest.identity.credential, data: { token: link.invitation.token }, expect: 200 });
  const NEW = `${OLD}&contract=2`;
  const made = await api('POST', `/challenges${NEW}`, { credential: host.identity.credential, data: { requestId: crypto.randomUUID(), friendPlayerId: guest.identity.playerId }, expect: 201 });

  // The guest's old tab: nothing waiting, nothing broken.
  const page = await (await openContext('william', guest.identity)).newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.name));
  const home = async () => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Your games' })).toBeVisible();
    await expect(page.getByText('Looking for your games…')).toBeHidden();
  };
  await home();
  await expect(page.getByRole('contentinfo')).toContainText('Build b145194');
  await expect(page.getByRole('heading', { name: 'Your games' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Games in progress' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name: host.name, exact: true })).toBeVisible();

  // Accepted from an updated client: the game appears in the old tab and opens.
  const accepted = await api('POST', `/challenges/${made.challenge.id}/accept${NEW}`, { credential: guest.identity.credential, expect: 200 });
  await home();
  await expect(page.getByRole('list', { name: 'Games in progress' }).getByRole('listitem')).toHaveCount(1);
  await openTable(page, `/#/game/${accepted.game.id}`);
  await expect(page).toHaveURL(new RegExp(`#/game/${accepted.game.id}$`));
  expect(errors).toEqual([]);
});

test('v0.6.0 opens a challenge link (#134) as its ordinary first page: readable, nothing accepted, and the link still works afterwards', async ({
  openContext,
  api,
}) => {
  const run = `${Date.now()}`;
  const NEW = `${OLD}&contract=2`;
  const hostName = uniqueName('Sigrid');
  const host = await api('POST', '/players', { data: { email: `sigrid-${run}@example.test`, displayName: hostName }, expect: 201 });
  const made = await api('POST', `/challenges${NEW}`, {
    credential: host.deviceCredential,
    data: { requestId: crypto.randomUUID(), type: 'chess', friendEmail: `oystein-${run}@example.test` },
    expect: 201,
  });
  const link = `/#/challenge/${made.link.token}`;
  const pending = async () => (await api('GET', `/challenges/${made.challenge.id}${NEW}`, { credential: host.deviceCredential, expect: 200 })).challenge;

  // Someone who has never been here: the old site has no such page, so it shows its email entry,
  // without the invitation wording it uses for links it knows. Nothing is broken, nothing accepted.
  const stranger = await (await openContext('stranger')).newPage();
  const errors: string[] = [];
  stranger.on('pageerror', (error) => errors.push(error.name));
  await stranger.goto(link);
  await expect(stranger.getByLabel('Your email')).toBeVisible();
  await expect(stranger.getByRole('contentinfo')).toContainText('Build b145194');
  await expect(stranger.getByText('challenges you')).toHaveCount(0);

  // A returning player with an old tab: their games, as always. The challenge is not there to see.
  const guestName = uniqueName('Oystein');
  const guest = await api('POST', '/players', { data: { email: `oystein-${run}@example.test`, displayName: guestName }, expect: 201 });
  const identity = { playerId: guest.player.id as string, displayName: guestName, credential: guest.deviceCredential as string };
  const page = await (await openContext('oystein', identity)).newPage();
  page.on('pageerror', (error) => errors.push(error.name));
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Your games' })).toBeVisible();
  await expect(page.getByText('Looking for your games…')).toBeHidden();
  await expect(page.getByRole('list', { name: 'Games in progress' })).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);

  // Opening it twice in the old site used nothing up: the challenge still waits, and the link
  // is accepted once the guest has the updated site (here: the API as that site calls it).
  expect((await pending()).state).toBe('pending');
  const accepted = await api('POST', `/challenges/link/accept${NEW}`, { credential: identity.credential, data: { token: made.link.token }, expect: 200 });
  await openTable(page, `/#/game/${accepted.game.id}`);
  await expect(page).toHaveURL(new RegExp(`#/game/${accepted.game.id}$`));
});
