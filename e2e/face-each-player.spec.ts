// Face each player (#204): Play on one device, Chess and Fischer Random, on the actual local
// routes. Black's artwork turns to face the player at the top of a device laid flat; the board,
// its squares, their names, moves and saves stay exactly as they are. Nothing here needs a player
// or the backend: one-device games live in this browser only.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const CHESS_KEY = 'friendlygames.localChess';
const FISCHER_KEY = 'friendlygames.localChess960';
const TURNED = 'matrix(-1, 0, 0, -1, 0, 0)';

const square = (page: Page, name: string) => page.locator(`[data-square="${name}"]`);
const choice = (page: Page) => page.getByRole('checkbox', { name: 'Face each player' });
const transformOf = (page: Page, name: string) => square(page, name).locator('img.piece').evaluate((img) => getComputedStyle(img).transform);
const saved = (page: Page, key: string) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), key);
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
/** Where on the page every square and every piece is drawn. */
const geometry = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-square]')].map((el) => {
      const box = (r: DOMRect) => [r.left + window.scrollX, r.top + window.scrollY, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(',');
      const img = el.querySelector('img.piece');
      return `${el.dataset.square}:${box(el.getBoundingClientRect())}:${img ? box(img.getBoundingClientRect()) : '-'}`;
    }),
  );

const shot = async (page: Page, path: string) => (await page.screenshot({ path }), path);

async function move(page: Page, ...moves: string[]) {
  for (const m of moves) {
    await square(page, m.slice(0, 2)).click();
    await square(page, m.slice(2, 4)).click();
  }
}

/** Open a one-device route with this saved game, as a browser that had played it before. */
async function openSaved(page: Page, route: string, key: string, initialFen: string) {
  await page.goto(route);
  await page.evaluate(([k, fen]) => localStorage.setItem(k, JSON.stringify({ schemaVersion: 1, initialFen: fen, moves: [] })), [key, initialFen]);
  await page.reload();
}

test('Chess on one device: chosen, Black faces the top player through moves and captures; squares, names, keys and the save are untouched; a reload is ordinary again', async ({ page }) => {
  await page.goto('/#/local');
  await expect(page.getByRole('status')).toHaveText('White to move');
  await expect(choice(page)).not.toBeChecked();
  await expect(page.locator('.piece-turned')).toHaveCount(0);
  expect(await transformOf(page, 'e8')).toBe('none');
  const before = await geometry(page);
  const names = await page.locator('[data-square]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));

  const storedBefore = await page.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)]);
  await choice(page).check();
  await expect(page.locator('.piece-turned')).toHaveCount(16);
  expect(await transformOf(page, 'e8')).toBe(TURNED);
  expect(await transformOf(page, 'b8')).toBe(TURNED);
  expect(await transformOf(page, 'e1')).toBe('none');
  // Only the artwork turned: every square and every piece is drawn where it was, named as it was,
  // and the board itself is not rotated.
  expect(await geometry(page)).toEqual(before);
  expect(await page.locator('[data-square]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(names);
  expect(await page.getByRole('grid', { name: 'Chess board' }).evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  expect((await square(page, 'a8').boundingBox())!.y).toBeLessThan((await square(page, 'a1').boundingBox())!.y);

  // A move by each colour, then a capture by each.
  await move(page, 'e2e4', 'd7d5');
  expect(await transformOf(page, 'd5')).toBe(TURNED);
  expect(await transformOf(page, 'e4')).toBe('none');
  await move(page, 'e4d5');
  await expect(square(page, 'd5')).toHaveAccessibleName('d5, white pawn');
  expect(await transformOf(page, 'd5')).toBe('none');
  await move(page, 'd8d5');
  await expect(square(page, 'd5')).toHaveAccessibleName('d5, black queen');
  expect(await transformOf(page, 'd5')).toBe(TURNED);
  await expect(page.getByRole('status')).toHaveText('White to move');

  // Changing the choice keeps a selected piece and its legal squares.
  await square(page, 'g1').click();
  await expect(square(page, 'g1')).toHaveAttribute('aria-selected', 'true');
  await choice(page).uncheck();
  await expect(page.locator('.piece-turned')).toHaveCount(0);
  await expect(square(page, 'g1')).toHaveAttribute('aria-selected', 'true');
  await expect(square(page, 'f3')).toHaveAccessibleName('f3, empty, legal move');
  await choice(page).check();
  await expect(square(page, 'g1')).toHaveAttribute('aria-selected', 'true');
  await square(page, 'f3').click();
  await expect(square(page, 'f3')).toHaveAccessibleName('f3, white knight');

  // The keyboard goes where it went: up is towards rank 8, Enter selects and moves.
  await square(page, 'd5').focus();
  await page.keyboard.press('ArrowUp');
  await expect(square(page, 'd6')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(square(page, 'd5')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(square(page, 'c5')).toHaveAccessibleName('c5, black queen');
  expect(await transformOf(page, 'c5')).toBe(TURNED);

  const record = await saved(page, CHESS_KEY);
  expect(record.moves).toEqual(['e2e4', 'd7d5', 'e4d5', 'd8d5', 'g1f3', 'd5c5']);
  expect(Object.keys(record).sort()).toEqual(['initialFen', 'moves', 'schemaVersion']);
  // The choice is kept nowhere: the browser's storage holds what it held before it was made.
  expect(await page.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)])).toEqual(storedBefore);
  await fits(page);

  // A reload shows the same game the ordinary way.
  await page.reload();
  await expect(square(page, 'c5')).toHaveAccessibleName('c5, black queen');
  await expect(choice(page)).not.toBeChecked();
  await expect(page.locator('.piece-turned')).toHaveCount(0);
  expect((await saved(page, CHESS_KEY)).moves).toHaveLength(6);

  // A new game in the same view keeps the choice.
  await choice(page).check();
  await page.getByRole('button', { name: 'New game' }).click();
  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByRole('status')).toHaveText('White to move');
  await expect(choice(page)).toBeChecked();
  await expect(page.locator('.piece-turned')).toHaveCount(16);
});

test('Chess on one device, facing players: promotion artwork follows the promoting side with all four choices and Cancel by touch and keyboard; castling by both sides', async ({ page }) => {
  await openSaved(page, '/#/local', CHESS_KEY, 'rn2k2r/P7/8/8/8/8/p4P2/RN2K2R b KQkq - 0 1');
  await expect(page.getByRole('status')).toHaveText('Black to move');
  await choice(page).check();

  // Black promotes: its artwork is turned, the words are not.
  await move(page, 'a2b1');
  const dialog = page.getByRole('dialog', { name: 'Promote pawn to' });
  await expect(dialog.getByRole('button')).toHaveText(['Queen', 'Rook', 'Bishop', 'Knight', 'Cancel']);
  expect(await dialog.locator('img').evaluateAll((imgs) => imgs.map((img) => getComputedStyle(img).transform))).toEqual([TURNED, TURNED, TURNED, TURNED]);
  expect(await dialog.locator('.promotion-choice span').evaluateAll((els) => els.map((el) => getComputedStyle(el).transform))).toEqual(['none', 'none', 'none', 'none']);
  // The whole dialog is on the board and inside the screen.
  const card = (await dialog.locator('.promotion-card').boundingBox())!;
  const frame = (await page.locator('.board-frame').boundingBox())!;
  expect(card.x).toBeGreaterThanOrEqual(frame.x - 1);
  expect(card.x + card.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
  // It is modal: the choice outside cannot be changed until promotion is chosen or cancelled.
  expect(await choice(page).evaluate((el) => el.closest('[inert]') !== null)).toBe(true);
  await expect(dialog.getByRole('button', { name: 'Queen' })).toBeFocused();

  // Cancel from the keyboard: the pawn is back, focus on its square, the choice usable again.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(square(page, 'a2')).toHaveAccessibleName('a2, black pawn');
  await expect(square(page, 'a2')).toBeFocused();
  await expect(choice(page)).toBeChecked();
  expect(await choice(page).evaluate((el) => el.closest('[inert]') !== null)).toBe(false);

  // Cancel by its button, then choose by touch or click.
  await move(page, 'a2b1');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(square(page, 'a2')).toHaveAccessibleName('a2, black pawn');
  await move(page, 'a2b1');
  await dialog.getByRole('button', { name: 'Knight' }).click();
  await expect(square(page, 'b1')).toHaveAccessibleName('b1, black knight');
  await expect(square(page, 'b1')).toBeFocused();
  expect(await transformOf(page, 'b1')).toBe(TURNED);

  // White promotes upright, from the keyboard.
  await move(page, 'a7b8');
  await expect(dialog).toBeVisible();
  expect(await dialog.locator('img').evaluateAll((imgs) => imgs.map((img) => getComputedStyle(img).transform))).toEqual(['none', 'none', 'none', 'none']);
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Rook' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(square(page, 'b8')).toHaveAccessibleName('b8, white bishop');
  expect(await transformOf(page, 'b8')).toBe('none');

  // Castling, Black then White: king and rook face their own player.
  await move(page, 'e8g8');
  await expect(square(page, 'g8')).toHaveAccessibleName('g8, black king');
  await expect(square(page, 'f8')).toHaveAccessibleName('f8, black rook');
  expect(await transformOf(page, 'g8')).toBe(TURNED);
  expect(await transformOf(page, 'f8')).toBe(TURNED);
  await move(page, 'e1g1');
  await expect(square(page, 'g1')).toHaveAccessibleName('g1, white king');
  await expect(square(page, 'f1')).toHaveAccessibleName('f1, white rook');
  expect(await transformOf(page, 'g1')).toBe('none');
  expect(await transformOf(page, 'f1')).toBe('none');
  expect((await saved(page, CHESS_KEY)).moves).toEqual(['a2b1n', 'a7b8b', 'e8g8', 'e1g1']);
});

test('Fischer Random on one device, facing players: the castle controls castle both sides, its saved game stays apart from Chess, and the other game type starts ordinary', async ({ page }) => {
  // A chess game first, to be found untouched afterwards.
  await page.goto('/#/local');
  await move(page, 'e2e4');
  // Kf between Rb and Rg for both sides, nothing in the way.
  await openSaved(page, '/#/local/chess960', FISCHER_KEY, '1r3kr1/pppppppp/8/8/8/8/PPPPPPPP/1R3KR1 w GBgb - 0 1');
  await expect(page.getByRole('region', { name: 'Fischer Random: White vs Black' })).toBeVisible();
  await choice(page).check();
  await expect(page.locator('.piece-turned')).toHaveCount(11);

  await square(page, 'f1').click();
  await page.getByRole('button', { name: 'Castle queenside: king to c1, rook to d1' }).click();
  await expect(square(page, 'c1')).toHaveAccessibleName('c1, white king');
  expect(await transformOf(page, 'c1')).toBe('none');
  await square(page, 'f8').click();
  // A tap on the castle square is still not a castle: the control is.
  await square(page, 'g8').click();
  await expect(page.locator('.game-notice')).toHaveText('To castle, use a castle button below the board.');
  await expect(square(page, 'f8')).toHaveAccessibleName('f8, black king, selected');
  await page.getByRole('button', { name: 'Castle kingside: king to g8, rook to f8' }).click();
  await expect(square(page, 'g8')).toHaveAccessibleName('g8, black king');
  await expect(square(page, 'f8')).toHaveAccessibleName('f8, black rook');
  expect(await transformOf(page, 'g8')).toBe(TURNED);
  expect(await transformOf(page, 'f8')).toBe(TURNED);
  expect((await saved(page, FISCHER_KEY)).moves).toEqual(['f1b1', 'f8g8']);
  await fits(page);

  // The other game type is its own view: ordinary, with its own game.
  await page.getByRole('navigation', { name: 'Game type' }).getByRole('link', { name: 'Chess', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Chess: White vs Black' })).toBeVisible();
  await expect(choice(page)).not.toBeChecked();
  await expect(page.locator('.piece-turned')).toHaveCount(0);
  await expect(square(page, 'e4')).toHaveAccessibleName('e4, white pawn');
  expect((await saved(page, CHESS_KEY)).moves).toEqual(['e2e4']);
  // And back: the Fischer Random game is as it was left, shown the ordinary way.
  await page.getByRole('navigation', { name: 'Game type' }).getByRole('link', { name: 'Fischer Random', exact: true }).click();
  await expect(square(page, 'g8')).toHaveAccessibleName('g8, black king');
  await expect(choice(page)).not.toBeChecked();
});

for (const [name, viewport] of [
  ['a tablet upright', { width: 820, height: 1180 }],
  ['a tablet on its side', { width: 1180, height: 820 }],
  ['320 px', { width: 320, height: 640 }],
] as const) {
  test(`Face each player on ${name}: the choice is reachable, nothing overflows, and the board is the size it was`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await openSaved(page, '/#/local', CHESS_KEY, 'rn2k2r/P7/8/8/8/8/p4P2/RN2K2R b KQkq - 0 1');
    const board = page.getByRole('grid', { name: 'Chess board' });
    const before = (await board.boundingBox())!;
    await choice(page).scrollIntoViewIfNeeded();
    const label = (await page.locator('.face-choice').boundingBox())!;
    expect(label.height).toBeGreaterThanOrEqual(44);
    expect(label.x).toBeGreaterThanOrEqual(0);
    expect(label.x + label.width).toBeLessThanOrEqual(viewport.width);
    await page.locator('.face-choice').click();
    await expect(choice(page)).toBeChecked();
    await page.evaluate(() => window.scrollTo(0, 0));
    const after = (await board.boundingBox())!;
    expect([after.width, after.height]).toEqual([before.width, before.height]);
    await fits(page);
    await testInfo.attach(`facing-${viewport.width}x${viewport.height}`, { path: await shot(page, testInfo.outputPath(`facing-${viewport.width}x${viewport.height}.png`)), contentType: 'image/png' });

    await move(page, 'a2b1');
    const dialog = page.getByRole('dialog', { name: 'Promote pawn to' });
    for (const button of await dialog.getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    }
    await fits(page);
    await testInfo.attach(`facing-promotion-${viewport.width}x${viewport.height}`, { path: await shot(page, testInfo.outputPath(`facing-promotion-${viewport.width}x${viewport.height}.png`)), contentType: 'image/png' });
    await dialog.getByRole('button', { name: 'Queen' }).click();
    await expect(square(page, 'b1')).toHaveAccessibleName('b1, black queen');
    expect(await transformOf(page, 'b1')).toBe(TURNED);
  });
}
