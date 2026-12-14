// Your games as three views (#156): Needs you, Waiting and Finished, with counts that say what
// they count. Independent browsers against the real backend, on desktop and phone. Players, games
// and the other players' answers are made through the API; what the player under test does is
// done in the page.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, finishedWith, LOAD_BUDGET, lobbyLoaded, lobbyTab, ongoingGame, ongoingGames, openLobby, openTable, showTab, test, theirTurn, uniqueName, yourTurn } from './fixtures';

const SYNC = { timeout: LOAD_BUDGET };
// The lobby looks again every 15 seconds while it is visible.
const POLLED = { timeout: 30_000 };
// Setup calls start games at once, as a site from before challenges did.
const OLD = '?types=chess,chess960,yatzy';
const NEW = `${OLD}&contract=2`;
type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Friend {
  name: string;
  id: string;
  credential: string;
  page: Page;
}
const runId = (project: string) => `${Date.now()}-${project}-${crypto.randomUUID().slice(0, 8)}`;

async function friend(api: Api, context: BrowserContext, base: string, run: string, name = uniqueName(base)): Promise<Friend> {
  const entered = await api('POST', '/players', { data: { email: `${base.toLowerCase()}-${run}@example.test`, displayName: name }, expect: 201 });
  const identity = { playerId: entered.player.id, displayName: name, credential: entered.deviceCredential };
  await context.addInitScript((saved) => localStorage.setItem('friendlygames.identity', JSON.stringify(saved)), identity);
  return { name, id: entered.player.id, credential: entered.deviceCredential, page: await context.newPage() };
}
async function connect(api: Api, host: Friend, guests: Friend[]) {
  for (const guest of guests) {
    const { invitation } = await api('POST', '/friend-invitations', { credential: host.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
    await api('POST', '/friend-invitations/accept', { credential: guest.credential, data: { token: invitation.token }, expect: 200 });
  }
}
/** A chess game that is on at once: `white` moves first. */
const chess = async (api: Api, white: Friend, black: Friend) =>
  (await api('POST', `/games${OLD}`, { credential: white.credential, data: { friendPlayerId: black.id, requestId: crypto.randomUUID(), type: 'chess' }, expect: 201 })).game;
const act = (api: Api, who: Friend, gameId: string, revision: number, action: unknown) =>
  api('POST', `/games/${gameId}/actions${NEW}`, { credential: who.credential, data: { requestId: crypto.randomUUID(), expectedRevision: revision, action }, expect: 200 });
const challenge = async (api: Api, host: Friend, guest: Friend) =>
  (await api('POST', `/challenges${NEW}`, { credential: host.credential, data: { requestId: crypto.randomUUID(), type: 'chess', friendPlayerId: guest.id }, expect: 201 })).challenge;
const count = (page: Page, name: 'Needs you' | 'Waiting' | 'Finished', words: RegExp) => expect(lobbyTab(page, name)).toHaveAccessibleName(words, POLLED);
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test('what needs the player is apart from what waits, counted in games and challenges, and follows them as they change', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const LONG = uniqueName('Maximilian Fitzgerald-Montgomery').slice(0, 40);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run, LONG);
  const ingrid = await friend(api, await openContext('ingrid'), 'Ingrid', run);
  await connect(api, arne, [harald, ingrid]);

  // Two games on Arne's move, one on Harald's, a Yatzy table on Arne's turn, a finished game,
  // a challenge for Arne to answer and one he sent.
  const mine = await chess(api, arne, harald);
  const second = await chess(api, arne, ingrid);
  const theirs = await chess(api, harald, arne);
  const done = await chess(api, arne, harald);
  await act(api, harald, done.id, done.revision, { type: 'resign' });
  const table = (await api('POST', `/games${OLD}`, { credential: arne.credential, data: { type: 'yatzy', mode: 'forced', friendPlayerIds: [harald.id], requestId: crypto.randomUUID() }, expect: 201 })).game;
  await challenge(api, harald, arne);
  await challenge(api, arne, ingrid);

  await arne.page.setViewportSize({ width: 320, height: 640 });
  await openLobby(arne.page);

  // Needs you opens first: three games and the challenge, each once, and nothing that waits.
  await expect(lobbyTab(arne.page, 'Needs you')).toHaveAttribute('aria-selected', 'true');
  await count(arne.page, 'Needs you', /, 4 games and challenges$/);
  await count(arne.page, 'Waiting', /, 2 games and challenges$/);
  await count(arne.page, 'Finished', /, 1 game$/);
  for (const id of [mine.id, second.id, table.id]) await expect(yourTurn(arne.page).locator(`a[href="#/game/${id}"]`)).toBeVisible();
  await expect(yourTurn(arne.page).getByRole('link')).toHaveCount(3);
  await expect(arne.page.getByRole('list', { name: 'Challenges to answer' }).getByText(`${LONG} challenges you to Chess`)).toBeVisible();
  await expect(ongoingGame(arne.page, theirs.id)).toBeHidden();
  await expect(arne.page.getByText('Your Chess challenge to', { exact: false })).toBeHidden();
  // Both ways to begin are in sight above the views, at 320px, with a 40-character name on the page.
  await expect(arne.page.getByRole('button', { name: /^Start a game/ })).toBeInViewport();
  await expect(arne.page.getByRole('button', { name: /^Invite a friend/ })).toBeInViewport();
  await fits(arne.page);

  // With the keyboard: Right selects Waiting and shows it; nothing of Needs you is in it.
  await lobbyTab(arne.page, 'Needs you').focus();
  await arne.page.keyboard.press('ArrowRight');
  await expect(lobbyTab(arne.page, 'Waiting')).toBeFocused();
  await expect(lobbyTab(arne.page, 'Waiting')).toHaveAttribute('aria-selected', 'true');
  await expect(theirTurn(arne.page).getByRole('link')).toHaveCount(1);
  await expect(theirTurn(arne.page).locator(`a[href="#/game/${theirs.id}"]`)).toContainText(`${LONG}’s move`);
  await expect(arne.page.getByRole('list', { name: 'Challenges waiting for others' }).getByText(`Your Chess challenge to ${ingrid.name}`)).toBeVisible();
  await expect(yourTurn(arne.page)).toBeHidden();
  await fits(arne.page);

  // Harald moves: that game now needs Arne. The counts follow; Arne stays on Waiting, focus where it was.
  await act(api, harald, theirs.id, theirs.revision, { type: 'move', from: 'e2', to: 'e4' });
  await count(arne.page, 'Needs you', /, 5 games and challenges$/);
  await count(arne.page, 'Waiting', /, 1 game or challenge$/);
  await expect(lobbyTab(arne.page, 'Waiting')).toHaveAttribute('aria-selected', 'true');
  await expect(lobbyTab(arne.page, 'Waiting')).toBeFocused();
  await expect(theirTurn(arne.page)).toHaveCount(0);

  // Arne scores at the Yatzy table: it is Harald's turn there, so the table waits.
  const thrown = (await act(api, arne, table.id, table.revision, { type: 'throw', keep: [] })).game;
  await act(api, arne, table.id, thrown.revision, { type: 'score', row: 'ones' });
  await count(arne.page, 'Waiting', /, 2 games and challenges$/);
  await count(arne.page, 'Needs you', /, 4 games and challenges$/);
  await expect(theirTurn(arne.page).locator(`a[href="#/game/${table.id}"]`)).toContainText('Yatzy · Forced · 2 players');

  // Ingrid resigns the game with Arne: it leaves both views and is counted under Finished.
  await act(api, ingrid, second.id, second.revision, { type: 'resign' });
  await count(arne.page, 'Finished', /, 2 games$/);
  await count(arne.page, 'Needs you', /, 3 games and challenges$/);
  await expect(ongoingGame(arne.page, second.id)).toHaveCount(0);

  // Arne accepts Harald's challenge: the game starts and opens, and is then his to wait for.
  await showTab(arne.page, 'Needs you');
  await arne.page.getByRole('list', { name: 'Challenges to answer' }).getByRole('button', { name: 'Accept' }).click();
  await openTable(arne.page);
  await expect(arne.page.getByRole('status')).toHaveText(`${LONG}’s move`);
  const started = arne.page.url().split('/game/')[1];
  expect(started).not.toBe(theirs.id);
  await arne.page.goBack();
  await lobbyLoaded(arne.page);
  // Back from the table, he is where he was; the challenge is gone and its game waits for Harald.
  await expect(lobbyTab(arne.page, 'Needs you')).toHaveAttribute('aria-selected', 'true');
  await expect(arne.page.locator('ul.challenges[aria-label="Challenges to answer"]')).toHaveCount(0);
  await count(arne.page, 'Needs you', /, 2 games and challenges$/);
  await count(arne.page, 'Waiting', /, 3 games and challenges$/);
  await expect(ongoingGame(arne.page, started)).toHaveCount(1);
  await expect(ongoingGames(arne.page)).toHaveCount(4); // every ongoing game, each in exactly one view

  // Finished: one row per friend with its tally; the games are inside it.
  const row = await finishedWith(arne.page, `With ${LONG}`);
  await expect(row.locator('.finished-friend-tally')).toHaveText(`You 1 · Draws 0 · ${LONG} 0`);
  await expect(row.getByRole('link')).toHaveCount(1);
  await fits(arne.page);
});

test('a long list opens a few at a time, keeps every game reachable, and is as it was after a table', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  await connect(api, arne, [harald]);
  const games: { id: string }[] = [];
  for (let i = 0; i < 8; i++) games.push(await chess(api, arne, harald));

  await arne.page.setViewportSize({ width: 320, height: 640 });
  await openLobby(arne.page);
  await count(arne.page, 'Needs you', /, 8 games and challenges$/);
  await expect(arne.page.getByRole('heading', { name: 'Your turn (8)' })).toBeVisible();
  const links = yourTurn(arne.page).getByRole('link');
  await expect(links).toHaveCount(5);

  // With the keyboard: Show more reveals the rest in place and puts focus on the first new game.
  await arne.page.getByRole('button', { name: 'Show 3 more games' }).focus();
  await arne.page.keyboard.press('Enter');
  await expect(links).toHaveCount(8);
  await expect(links.nth(5)).toBeFocused();
  await expect(arne.page.getByRole('button', { name: /^Show \d+ more/ })).toHaveCount(0);
  for (const game of games) await expect(ongoingGame(arne.page, game.id)).toHaveCount(1);
  await fits(arne.page);

  // Opening the last one and coming back: same view, the list still open.
  await showTab(arne.page, 'Waiting');
  await showTab(arne.page, 'Needs you');
  await links.nth(7).click();
  await openTable(arne.page);
  expect(arne.page.url()).not.toMatch(/needs|waiting|tab/i); // nothing about the view is in the address
  await arne.page.goBack();
  await lobbyLoaded(arne.page);
  await expect(links).toHaveCount(8);

  // A reload is a fresh visit: Needs you, lists at their first few.
  await showTab(arne.page, 'Finished');
  await arne.page.reload();
  await lobbyLoaded(arne.page);
  await expect(lobbyTab(arne.page, 'Needs you')).toHaveAttribute('aria-selected', 'true');
  await expect(links).toHaveCount(5);
});

test('what could not be loaded is never shown as none, and comes back by itself', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  await connect(api, arne, [harald]);
  await chess(api, arne, harald);
  await challenge(api, harald, arne);

  // Challenges cannot be loaded: the games are shown, and the counts say "at least".
  const challenges = '**/game-api/challenges?*';
  await arne.page.route(challenges, (route) => (route.request().method() === 'GET' ? route.abort('connectionreset') : route.continue()));
  await arne.page.goto('/');
  await expect(lobbyTab(arne.page, 'Needs you')).toHaveAccessibleName(/, at least 1 game or challenge; challenges could not be loaded$/, SYNC);
  await expect(lobbyTab(arne.page, 'Needs you')).toContainText('1+');
  await expect(lobbyTab(arne.page, 'Waiting')).toContainText('0+');
  await expect(arne.page.getByText('Couldn’t load your challenges. The rest is shown; counts may be short.', { exact: false })).toBeVisible();
  await expect(yourTurn(arne.page).getByRole('link')).toHaveCount(1);
  await expect(arne.page.getByText('Challenges to answer could not be loaded, so there may be more here than you see.')).toBeVisible();
  await expect(arne.page.getByText('Nothing needs you', { exact: false })).toHaveCount(0);
  await showTab(arne.page, 'Waiting');
  await expect(arne.page.getByText('Challenges waiting for others could not be loaded.')).toBeVisible();
  await expect(arne.page.getByText('Nothing is waiting for anyone else.')).toBeHidden();

  // The connection is back: the next look fills it in, on the view he is on.
  await arne.page.unroute(challenges);
  await count(arne.page, 'Needs you', /, 2 games and challenges$/);
  await expect(arne.page.getByText('Couldn’t load', { exact: false })).toHaveCount(0);
  await expect(lobbyTab(arne.page, 'Waiting')).toHaveAttribute('aria-selected', 'true');
  await expect(arne.page.getByText('Nothing is waiting for anyone else.')).toBeVisible();

  // Nothing at all can be loaded on a fresh visit: no number anywhere, and no empty view.
  await arne.page.route('**/game-api/**', (route) => (route.request().method() === 'GET' ? route.abort('connectionreset') : route.continue()));
  await arne.page.reload();
  for (const name of ['Needs you', 'Waiting', 'Finished'] as const) await expect(lobbyTab(arne.page, name)).toHaveAccessibleName(/count could not be loaded$/, SYNC);
  await expect(arne.page.getByText('Nothing needs you', { exact: false })).toHaveCount(0);
  await arne.page.unroute('**/game-api/**');
  await count(arne.page, 'Needs you', /, 2 games and challenges$/);
});
