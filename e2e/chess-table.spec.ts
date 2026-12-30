// The chess table (#158): status first, then the board, then what needs the player, then Moves,
// Game and the rules as sections that open in place. Independent browsers against the real
// backend, on desktop and phone, with throwaway players and games only.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, LOAD_BUDGET, openSection, openTable, test, uniqueName } from './fixtures';

const ALL = '?types=chess,chess960,yatzy';
type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Friend {
  name: string;
  email: string;
  credential: string;
  page: Page;
}

async function friend(api: Api, context: BrowserContext, base: string, run: string, displayName = uniqueName(base)): Promise<Friend> {
  const email = `${base.toLowerCase()}-${run}@example.test`;
  const entered = await api('POST', '/players', { data: { email, displayName }, expect: 201 });
  const identity = { playerId: entered.player.id, displayName, credential: entered.deviceCredential };
  await context.addInitScript((saved) => localStorage.setItem('friendlygames.identity', JSON.stringify(saved)), identity);
  return { name: displayName, email, credential: entered.deviceCredential, page: await context.newPage() };
}

/** A chess game `white` started and `black` joined, with these moves played through the API. */
async function chessGame(api: Api, white: Friend, black: Friend, moves: string[] = []) {
  const { invitation } = await api('POST', `/games${ALL}`, { credential: white.credential, data: { friendEmail: black.email, type: 'chess' }, expect: 201 });
  let { game } = await api('POST', `/invitations/redeem${ALL}`, { credential: black.credential, data: { token: invitation.token }, expect: 200 });
  for (const [i, uci] of moves.entries()) {
    ({ game } = await api('POST', `/games/${game.id}/actions${ALL}`, {
      credential: (i % 2 === 0 ? white : black).credential,
      data: { requestId: crypto.randomUUID(), expectedRevision: game.revision, action: { type: 'move', from: uci.slice(0, 2), to: uci.slice(2, 4) } },
      expect: 200,
    }));
  }
  return game.id as string;
}

const runId = (project: string) => `${Date.now()}-${project}-${crypto.randomUUID().slice(0, 8)}`;
const square = (page: Page, name: string) => page.locator(`[data-square="${name}"]`);
const section = (page: Page, name: string) => page.locator('details.disclosure').filter({ has: page.getByRole('heading', { name: new RegExp(`^${name}`) }) });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
const bottom = async (page: Page, selector: string) => page.locator(selector).last().evaluate((el) => Math.round(el.getBoundingClientRect().bottom + window.scrollY));
const top = async (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
/** Nothing inside the page scrolls on its own below the wide layout: the page is the only thing that moves. */
const scrollers = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('main *')].filter((el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1).map((el) => el.className),
  );

test('at 320 by 640: status, both plates and the whole board on the first screen; sections open by keyboard without touching the board', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const LONG = `${'W'.repeat(27)}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`; // 40 characters, the limit
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run, LONG);
  // 22 plies, so the move list is long enough to have needed its own scrolling before.
  const opening = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'c2c3', 'g8f6', 'd2d3', 'd7d6', 'b1d2', 'a7a6', 'c4b3', 'c5a7', 'h2h3', 'h7h6', 'd2f1', 'c8e6', 'f1g3', 'e6b3', 'd1b3', 'd8d7'];
  const gameId = await chessGame(api, arne, harald, opening);
  const page = arne.page;
  await page.setViewportSize({ width: 320, height: 640 });
  await openTable(page, `/#/game/${gameId}`);
  await expect(page.getByRole('status')).toHaveText('Your move');
  // A game with a friend has no Face each player (#204): nothing is turned and nothing offers it.
  await expect(page.locator('img.piece')).toHaveCount(30); // two were captured in the opening above
  await expect(page.locator('.piece-turned')).toHaveCount(0);
  // Nor the far player's coordinates (#209): the sixteen it always had.
  await expect(page.locator('.board .coord')).toHaveCount(16);
  await expect(page.locator('.coord-far, .label-turned')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Face each player' })).toHaveCount(0);

  // In reading order: what this is and whose move, the opponent, the board, you. All on the first screen.
  const order = [await top(page, '.table-head'), await top(page, '.table .player-plate'), await top(page, '.board-frame'), await bottom(page, '.table .player-plate')];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(await bottom(page, '.table')).toBeLessThanOrEqual(640);
  // The board is not shrunk to make that fit: 260 px of the 320, as before, inside the page's and the table's own edges.
  const board = (await page.getByRole('grid', { name: 'Chess board' }).boundingBox())!;
  expect(board.width).toBeGreaterThanOrEqual(260);
  expect(Math.abs(board.width - board.height)).toBeLessThanOrEqual(1);
  await expect(page.locator('.table').getByText(LONG)).toBeVisible();
  await fits(page);

  // The sections are closed under the board, named, with the number of moves.
  await expect(section(page, 'Moves')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Moves (22)' })).toBeVisible();
  await expect(section(page, 'Moves')).not.toHaveAttribute('open', '');
  await expect(section(page, 'Game')).not.toHaveAttribute('open', '');
  await expect(page.getByRole('button', { name: 'Resign…' })).toBeHidden();

  // A piece is selected by keyboard; the sections are then opened and closed by keyboard.
  await square(page, 'b3').focus();
  await page.keyboard.press('Enter');
  await expect(square(page, 'b3')).toHaveAttribute('aria-selected', 'true');
  await section(page, 'Moves').locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(section(page, 'Moves')).toHaveAttribute('open', '');
  await expect(page.getByRole('list', { name: 'Moves' })).toContainText('Qxb3');
  await fits(page);
  // The page is the only thing that scrolls: all eleven rows are in it.
  expect(await scrollers(page)).toEqual([]);
  await expect(page.getByRole('list', { name: 'Moves' }).getByRole('listitem')).toHaveCount(11);
  await section(page, 'Game').locator('summary').focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Resign…' })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.getByRole('button', { name: 'Resign…' })).toBeHidden();

  // The selection is still there, and the move it was for is made.
  await expect(square(page, 'b3')).toHaveAttribute('aria-selected', 'true');
  await square(page, 'b7').click();
  await expect(square(page, 'b7')).toHaveAccessibleName('b7, white queen');
  await expect(page.getByRole('status')).toHaveText(`${LONG}’s move`);
  await expect(page.getByRole('heading', { name: 'Moves (23)' })).toBeVisible();
  await expect(section(page, 'Moves')).toHaveAttribute('open', ''); // still as the player left it
  await fits(page);

  // Harald answers while Arne has Game open: the status and the board show it, Game stays open.
  await openSection(page, 'Game');
  const { game } = await api('GET', `/games/${gameId}${ALL}`, { credential: harald.credential, expect: 200 });
  await api('POST', `/games/${gameId}/actions${ALL}`, {
    credential: harald.credential,
    data: { requestId: crypto.randomUUID(), expectedRevision: game.revision, action: { type: 'move', from: 'a8', to: 'b8' } },
    expect: 200,
  });
  await expect(page.getByRole('status')).toHaveText('Your move', { timeout: LOAD_BUDGET });
  await expect(square(page, 'b8')).toHaveAccessibleName('b8, black rook');
  await expect(section(page, 'Game')).toHaveAttribute('open', '');
  await expect(page.getByRole('heading', { name: 'Moves (24)' })).toBeVisible();
});

test('a lost move, a resignation and a finished game: Retry stays by the board, the questions stay in Game, review says when it is not the final position', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  const gameId = await chessGame(api, arne, harald, ['f2f3', 'e7e5']);
  const page = arne.page;
  await openTable(page, `/#/game/${gameId}`);
  await expect(page.getByRole('status')).toHaveText('Your move');

  // The move is saved, but its answer is lost (reads too, so polling cannot settle it first).
  await page.route('**/game-api/games/*/actions?*', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route('**/game-api/games/*', (route) => (route.request().method() === 'GET' ? route.abort('connectionreset') : route.fallback()));
  await square(page, 'g2').click();
  await square(page, 'g4').click();
  const failure = page.getByText(/Couldn’t confirm whether your move was saved/);
  await expect(failure).toBeVisible({ timeout: LOAD_BUDGET });
  const retry = page.getByRole('button', { name: 'Retry' });
  // Not inside a section, and before all of them: straight under the board on a phone, at the top of the side column on a wide screen.
  expect(await retry.evaluate((el) => el.closest('details') === null)).toBe(true);
  if (page.viewportSize()!.width < 960) {
    expect(await bottom(page, '.table')).toBeLessThanOrEqual((await retry.boundingBox())!.y + (await page.evaluate(() => window.scrollY)));
  } else {
    expect((await retry.boundingBox())!.x).toBeGreaterThan((await page.locator('.table').boundingBox())!.x + (await page.locator('.table').boundingBox())!.width);
    await expect(section(page, 'Moves')).toHaveAttribute('open', ''); // beside the board there is room for the moves
  }
  expect((await retry.boundingBox())!.y).toBeLessThan((await section(page, 'Moves').boundingBox())!.y);
  // Opening and closing a section leaves it there; resigning waits for it, as before.
  await openSection(page, 'Game');
  await expect(page.getByRole('button', { name: 'Resign…' })).toBeDisabled();
  await section(page, 'Game').locator('summary').click();
  await expect(retry).toBeVisible();
  await page.unroute('**/game-api/games/*/actions?*');
  await page.unroute('**/game-api/games/*');
  await retry.click();
  await expect(page.getByRole('status')).toHaveText(`${harald.name}’s move`, { timeout: LOAD_BUDGET });
  await expect(failure).toHaveCount(0);
  const saved = await api('GET', `/games/${gameId}${ALL}`, { credential: arne.credential, expect: 200 });
  expect(saved.game.chess.moves).toEqual(['f2f3', 'e7e5', 'g2g4']); // once

  // Harald mates. Arne's table shows the result; review and Play again are by the board.
  await api('POST', `/games/${gameId}/actions${ALL}`, {
    credential: harald.credential,
    data: { requestId: crypto.randomUUID(), expectedRevision: saved.game.revision, action: { type: 'move', from: 'd8', to: 'h4' } },
    expect: 200,
  });
  await expect(page.getByRole('status')).toHaveText(`Checkmate. ${harald.name} wins`, { timeout: LOAD_BUDGET });
  const review = page.getByRole('group', { name: 'Review the game' });
  await expect(review).toBeVisible();
  expect(await review.evaluate((el) => el.closest('details') === null)).toBe(true);
  await expect(page.getByRole('button', { name: /^Play again/ })).toBeVisible();
  await expect(review.getByText('Reviewing')).toHaveCount(0);

  // An earlier position is marked as such, on the board and in the list, with the way back.
  await openSection(page, 'Moves');
  await page.getByRole('button', { name: 'Move 1, Black: e5' }).click();
  await expect(review.getByText('Reviewing')).toBeVisible();
  await expect(review).toContainText('After move 1 (Black)');
  await expect(square(page, 'h4')).toHaveAccessibleName('h4, empty');
  await expect(page.getByRole('status')).toHaveText(`Checkmate. ${harald.name} wins`);
  // Closing and opening the sections keeps the position being looked at.
  await section(page, 'Moves').locator('summary').click();
  await openSection(page, 'Game');
  await expect(page.getByText(/^Finished \d+ \w+ \d{4}$/)).toBeVisible();
  await expect(square(page, 'h4')).toHaveAccessibleName('h4, empty');
  await expect(review).toContainText('After move 1 (Black)');
  await review.getByRole('button', { name: 'Back to the final position' }).click();
  await expect(square(page, 'h4')).toHaveAccessibleName('h4, black queen');
  await expect(review.getByText('Reviewing')).toHaveCount(0);

  // Deleting still asks first, inside Game, naming the game; leaving the question changes nothing.
  await page.getByRole('button', { name: 'Delete game…' }).click();
  const ask = page.getByRole('group', { name: 'Confirm deleting this game' });
  await expect(ask.getByText('Delete this game?')).toBeFocused();
  await expect(ask).toContainText(`Chess game with ${harald.name}`);
  expect(await ask.evaluate((el) => el.closest('details') !== null)).toBe(true);
  await ask.getByRole('button', { name: 'Keep it' }).click();
  await expect(ask).toHaveCount(0);
  await api('GET', `/games/${gameId}${ALL}`, { credential: harald.credential, expect: 200 });
});

test('resigning from Game: the question is asked there, and nothing is resigned by closing the section', async ({ openContext, api }, testInfo) => {
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  const gameId = await chessGame(api, arne, harald, ['e2e4']);
  const page = harald.page;
  await openTable(page, `/#/game/${gameId}`);
  await expect(page.getByRole('status')).toHaveText('Your move');
  await openSection(page, 'Game');
  await page.getByRole('button', { name: 'Resign…' }).click();
  const ask = page.getByRole('group', { name: 'Confirm resignation' });
  await expect(ask).toContainText(`Resign this game? ${arne.name} wins.`);
  await section(page, 'Game').locator('summary').click();
  await expect(ask).toBeHidden();
  expect((await api('GET', `/games/${gameId}${ALL}`, { credential: arne.credential, expect: 200 })).game.status).toBe('active');
  await openSection(page, 'Game');
  await ask.getByRole('button', { name: 'Resign', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(`You resigned. ${arne.name} wins`, { timeout: LOAD_BUDGET });
  expect((await api('GET', `/games/${gameId}${ALL}`, { credential: arne.credential, expect: 200 })).game).toMatchObject({ status: 'finished', termination: 'resignation' });
});

test('one-device play at 320px: what it is and whose move above the board, New game by the board, Moves as a section; the saved game survives', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/#/local');
  await expect(page.getByRole('status')).toHaveText('White to move');
  expect(await top(page, '.table-head')).toBeLessThan(await top(page, '.table'));
  await expect(page.locator('.table-head').getByRole('heading', { name: 'Playing on one device' })).toBeVisible();
  await expect(page.locator('.table-head').getByRole('navigation', { name: 'Game type' })).toBeVisible();
  expect(await bottom(page, '.table')).toBeLessThanOrEqual(640 + 60); // the head here also names the page and its two games
  await fits(page);

  await square(page, 'e2').click();
  await square(page, 'e4').click();
  await square(page, 'e7').click();
  await section(page, 'Moves').locator('summary').click();
  await expect(page.getByRole('list', { name: 'Moves' })).toContainText('e4');
  await expect(square(page, 'e7')).toHaveAttribute('aria-selected', 'true');
  await square(page, 'e5').click();
  await expect(page.getByRole('heading', { name: 'Moves (2)' })).toBeVisible();
  expect(await page.getByRole('button', { name: 'New game' }).evaluate((el) => el.closest('details') === null)).toBe(true);
  await fits(page);

  await page.reload();
  await expect(square(page, 'e5')).toHaveAccessibleName('e5, black pawn');
  await expect(page.getByRole('heading', { name: 'Moves (2)' })).toBeVisible();
  // Fischer Random has the same order, with its rules as a section.
  await page.getByRole('navigation', { name: 'Game type' }).getByRole('link', { name: 'Fischer Random' }).click();
  await expect(page.getByRole('heading', { name: 'About Fischer Random (Chess960)' })).toBeVisible();
  await expect(page.getByText(/To castle, select your king/)).toBeHidden();
  await fits(page);
});
