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

// ---------- Board markings (#209) ----------
// With the choice on, the far player has their own copy of the coordinates, turned to face them,
// and the names shown on legal squares and under a finger face whoever is to move.

/** Every coordinate label drawn on the board: its square, its text, which way it faces, where it is. */
const coordinates = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.board .coord')].map((el) => {
      const cell = el.closest<HTMLElement>('[data-square]')!;
      const c = cell.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return {
        square: cell.dataset.square!,
        text: el.textContent!,
        kind: el.classList.contains('coord-rank') ? 'rank' : 'file',
        turned: getComputedStyle(el).transform === 'matrix(-1, 0, 0, -1, 0, 0)',
        hidden: el.getAttribute('aria-hidden'),
        // Which corner of its square it sits in, and whether it is wholly inside the square.
        corner: `${r.top + r.height / 2 < c.top + c.height / 2 ? 'top' : 'bottom'}-${r.left + r.width / 2 < c.left + c.width / 2 ? 'left' : 'right'}`,
        inside: r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom,
        box: [r.left, r.top, r.right, r.bottom],
        size: parseFloat(getComputedStyle(el).fontSize),
        // What makes it readable over a piece: its own plate, drawn above the artwork.
        ink: getComputedStyle(el).color,
        plate: getComputedStyle(el).backgroundColor,
        above: getComputedStyle(el).position === 'absolute' && Number(getComputedStyle(el).zIndex) >= 1 && getComputedStyle(cell.querySelector('img.piece') ?? el).zIndex !== '2',
        onPiece: cell.querySelector('img.piece') !== null,
        // How much of its square the label takes.
        share: (r.width * r.height) / (c.width * c.height),
      };
    }),
  );
/** WCAG contrast of a label's letter against its own plate, and how solid the plate is. */
function readable(ink: string, plate: string) {
  const parse = (css: string) => (css.match(/[\d.]+/g) ?? []).map(Number);
  const [pr, pg, pb, pa = 1] = parse(plate);
  const lum = ([r, g, b]: number[]) => {
    const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  // The worst thing under the plate is a black piece: blend the plate over black.
  const overBlack = [pr, pg, pb].map((v) => v * pa);
  const [a, b] = [lum(parse(ink)), lum(overBlack)].sort((x, y) => y - x);
  return { contrast: (a + 0.05) / (b + 0.05), solid: pa };
}
const overlap = (a: number[], b: number[]) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const labelOf = (page: Page, name: string) => square(page, name).locator('.target-label');
/** How a label sits in its square: which way it faces and where its middle is. */
const placed = (page: Page, name: string) =>
  labelOf(page, name).evaluate((el) => {
    const c = el.closest('[data-square]')!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return {
      text: el.textContent,
      turned: m.a === -1 && m.d === -1,
      x: Math.round(((r.left + r.width / 2 - c.left) / c.width) * 100),
      y: Math.round(((r.top + r.height / 2 - c.top) / c.height) * 100),
      inside: r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5,
    };
  });
/** Put a finger on a square and keep it there: the name bubble shows while it is down. */
async function touchDown(page: Page, name: string) {
  await square(page, name).dispatchEvent('pointerdown', { pointerType: 'touch', bubbles: true });
}
const bubbleAt = (page: Page, name: string) =>
  page.evaluate((sq) => {
    const el = document.querySelector<HTMLElement>('.square-name');
    if (!el) return null;
    const c = document.querySelector(`[data-square="${sq}"]`)!.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return {
      text: el.textContent,
      turned: m.a === -1 && m.d === -1,
      side: r.bottom <= c.top + 1 ? 'above' : r.top >= c.bottom - 1 ? 'below' : 'over',
      centred: Math.abs(r.left + r.width / 2 - (c.left + c.width / 2)) < 1.5,
      onScreen: r.left >= 0 && r.right <= document.documentElement.clientWidth && r.top >= 0,
      takesTaps: getComputedStyle(el).pointerEvents !== 'none',
      hidden: el.getAttribute('aria-hidden'),
    };
  }, name);

for (const [type, route, key] of [
  ['Chess', '/#/local', CHESS_KEY],
  ['Fischer Random', '/#/local/chess960', FISCHER_KEY],
] as const) {
  test(`${type} on one device, facing players: both edges carry the real coordinates, the far ones turned; legal-square names and the touch bubble face the player to move, on both turns`, async ({ page }) => {
    // The same start for both types: every piece on its usual square, so the squares used below are the same.
    await openSaved(page, route, key, 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    await expect(page.getByRole('status')).toHaveText('White to move');

    // Off: sixteen labels, all upright, as before.
    const off = await coordinates(page);
    expect(off).toHaveLength(16);
    expect(off.some((c) => c.turned)).toBe(false);
    // Without the choice the labels have no plate: they are as they always were.
    expect(off.every((c) => readable(c.ink, c.plate).solid === 0)).toBe(true);
    const names = await page.locator('[data-square]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
    const before = await geometry(page);

    await choice(page).check();
    const on = await coordinates(page);
    const pick = (kind: string, turned: boolean) => on.filter((c) => c.kind === kind && c.turned === turned).map((c) => `${c.square}=${c.text}`);
    // The near player's: ranks down the left, files along the bottom, upright.
    expect(pick('rank', false)).toEqual(['a8=8', 'a7=7', 'a6=6', 'a5=5', 'a4=4', 'a3=3', 'a2=2', 'a1=1']);
    expect(pick('file', false)).toEqual(['a1=a', 'b1=b', 'c1=c', 'd1=d', 'e1=e', 'f1=f', 'g1=g', 'h1=h']);
    // The far player's: files along the top, ranks down the right, turned, each naming its own square.
    expect(pick('file', true)).toEqual(['a8=a', 'b8=b', 'c8=c', 'd8=d', 'e8=e', 'f8=f', 'g8=g', 'h8=h']);
    expect(pick('rank', true)).toEqual(['h8=8', 'h7=7', 'h6=6', 'h5=5', 'h4=4', 'h3=3', 'h2=2', 'h1=1']);
    for (const c of on) {
      expect(c.hidden, `${c.square} ${c.text}`).toBe('true');
      expect(c.inside, `${c.square} ${c.text} inside its square`).toBe(true);
      expect(c.size, `${c.square} ${c.text} size`).toBeGreaterThanOrEqual(10.5);
      const read = readable(c.ink, c.plate);
      expect(read.solid, `${c.square} ${c.text} plate`).toBeGreaterThanOrEqual(0.9);
      expect(read.contrast, `${c.square} ${c.text} contrast over a black piece`).toBeGreaterThanOrEqual(7);
      expect(c.above, `${c.square} ${c.text} drawn above the piece`).toBe(true);
      expect(c.share, `${c.square} ${c.text} share of its square`).toBeLessThan(0.2);
      // A point mirror: near ranks top-left and files bottom-right; far files top-left, far ranks bottom-right.
      const corner = c.kind === 'rank' ? (c.turned ? 'bottom-right' : 'top-left') : c.turned ? 'top-left' : 'bottom-right';
      // In a8 and h1 the far label is set beside the near one: the same edge, further along it.
      const beside = c.turned && ((c.square === 'a8' && c.kind === 'file') || (c.square === 'h1' && c.kind === 'rank'));
      if (beside) expect(c.corner.split('-')[0], `${c.square} ${c.text} edge`).toBe(corner.split('-')[0]);
      else expect(c.corner, `${c.square} ${c.text}`).toBe(corner);
    }
    // No two labels overlap anywhere, also in the two corners where both players' labels meet.
    for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) expect(overlap(on[i].box, on[j].box), `${on[i].square}:${on[i].text} over ${on[j].square}:${on[j].text}`).toBe(false);
    expect(on.filter((c) => c.square === 'a8').map((c) => c.text).sort()).toEqual(['8', 'a']);
    expect(on.filter((c) => c.square === 'h1').map((c) => c.text).sort()).toEqual(['1', 'h']);
    // Nothing else moved or was renamed.
    expect(await geometry(page)).toEqual(before);
    expect(await page.locator('[data-square]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(names);

    // White to move: names on legal squares upright and centred; the bubble upright, above the square.
    await square(page, 'e2').click();
    expect(await placed(page, 'e4')).toEqual({ text: 'e4', turned: false, x: 50, y: 50, inside: true });
    await touchDown(page, 'e2');
    expect(await bubbleAt(page, 'e2')).toEqual({ text: 'e2', turned: false, side: 'above', centred: true, onScreen: true, takesTaps: false, hidden: 'true' });
    // Also on the other colour's piece: it is the turn that counts.
    await touchDown(page, 'e7');
    expect(await bubbleAt(page, 'e7')).toMatchObject({ text: 'e7', turned: false, side: 'above' });
    await square(page, 'e4').click();
    await expect(page.getByRole('status')).toHaveText('Black to move');

    // Black to move: the same names, turned; the bubble turned, on the other side of the square.
    await square(page, 'd7').click();
    expect(await placed(page, 'd5')).toEqual({ text: 'd5', turned: true, x: 50, y: 50, inside: true });
    await expect(square(page, 'd5')).toHaveAccessibleName('d5, empty, legal move');
    await touchDown(page, 'd7');
    expect(await bubbleAt(page, 'd7')).toEqual({ text: 'd7', turned: true, side: 'below', centred: true, onScreen: true, takesTaps: false, hidden: 'true' });
    await touchDown(page, 'e4'); // a White piece, on Black's turn
    expect(await bubbleAt(page, 'e4')).toMatchObject({ text: 'e4', turned: true, side: 'below' });
    // A square at each edge: the bubble stays on the screen.
    await touchDown(page, 'a1');
    expect(await bubbleAt(page, 'a1')).toMatchObject({ text: 'a1', turned: true, side: 'below', onScreen: true });
    await touchDown(page, 'h8');
    expect(await bubbleAt(page, 'h8')).toMatchObject({ text: 'h8', turned: true, side: 'below', onScreen: true });
    // The bubble never takes the tap: the square under it is still the one chosen.
    await square(page, 'd7').dispatchEvent('pointerup', { pointerType: 'touch', bubbles: true });
    // Changing the choice with the piece selected: the selection stays, the names turn back and again.
    await choice(page).uncheck();
    await expect(square(page, 'd7')).toHaveAttribute('aria-selected', 'true');
    expect(await placed(page, 'd5')).toMatchObject({ text: 'd5', turned: false });
    await choice(page).check();
    await expect(square(page, 'd7')).toHaveAttribute('aria-selected', 'true');
    expect(await placed(page, 'd5')).toMatchObject({ text: 'd5', turned: true });
    await square(page, 'd5').click();
    await expect(page.getByRole('status')).toHaveText('White to move');

    // A capture square's name: White's in the top-right corner upright, Black's in the bottom-left turned.
    await square(page, 'e4').click();
    const whiteCapture = await placed(page, 'd5');
    expect(whiteCapture).toMatchObject({ text: 'd5', turned: false, inside: true });
    expect(whiteCapture.x).toBeGreaterThan(55);
    expect(whiteCapture.y).toBeLessThan(45);
    await square(page, 'd5').click();
    await square(page, 'd8').click();
    const blackCapture = await placed(page, 'd5');
    expect(blackCapture).toMatchObject({ text: 'd5', turned: true, inside: true });
    expect(blackCapture.x).toBeLessThan(45);
    expect(blackCapture.y).toBeGreaterThan(55);
    await expect(square(page, 'd5')).toHaveAccessibleName('d5, white pawn, capture');
    // Keyboard and pointer choose the same real squares: capture from the keyboard.
    await square(page, 'd8').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(square(page, 'd5')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(square(page, 'd5')).toHaveAccessibleName('d5, black queen');

    const record = await saved(page, key);
    expect(record.moves).toEqual(['e2e4', 'd7d5', 'e4d5', 'd8d5']);
    expect(Object.keys(record).sort()).toEqual(['initialFen', 'moves', 'schemaVersion']);
    await fits(page);

    // A reload is ordinary again: sixteen upright labels, the game kept.
    await page.reload();
    await expect(square(page, 'd5')).toHaveAccessibleName('d5, black queen');
    const again = await coordinates(page);
    expect(again).toHaveLength(16);
    expect(again.some((c) => c.turned)).toBe(false);
    // And without the choice Black's names are upright, as they always were.
    await square(page, 'd1').click();
    await square(page, 'e2').click();
    await square(page, 'd5').click();
    expect(await placed(page, 'd4')).toMatchObject({ text: 'd4', turned: false });
    await touchDown(page, 'd5');
    expect(await bubbleAt(page, 'd5')).toMatchObject({ text: 'd5', turned: false, side: 'above' });
  });
}

for (const [name, viewport] of [
  ['a tablet upright', { width: 820, height: 1180 }],
  ['a tablet on its side', { width: 1180, height: 820 }],
  ['320 px', { width: 320, height: 640 }],
] as const) {
  test(`board markings on ${name}: every coordinate is inside its square, readable and clear of the others; labels and bubbles stay on the screen on both turns`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto('/#/local');
    const board = page.getByRole('grid', { name: 'Chess board' });
    const size = (await board.boundingBox())!;
    await choice(page).scrollIntoViewIfNeeded();
    await page.locator('.face-choice').click();
    await page.evaluate(() => window.scrollTo(0, 0));
    expect([(await board.boundingBox())!.width, (await board.boundingBox())!.height]).toEqual([size.width, size.height]);

    const all = await coordinates(page);
    expect(all).toHaveLength(32);
    for (const c of all) {
      expect(c.inside, `${c.square} ${c.text} inside its square`).toBe(true);
      expect(c.size, `${c.square} ${c.text} size`).toBeGreaterThanOrEqual(10.5);
      const read = readable(c.ink, c.plate);
      expect(read.solid, `${c.square} ${c.text} plate`).toBeGreaterThanOrEqual(0.9);
      expect(read.contrast, `${c.square} ${c.text} contrast over a black piece`).toBeGreaterThanOrEqual(7);
      expect(c.above, `${c.square} ${c.text} drawn above the piece`).toBe(true);
      expect(c.share, `${c.square} ${c.text} share of its square`).toBeLessThan(0.2);
    }
    // The starting position is the hard case: every back-rank and a-/h-file label lies on a piece.
    expect(all.filter((c) => c.onPiece).map((c) => `${c.square}=${c.text}`).sort()).toEqual(
      ['a1=1', 'a1=a', 'a2=2', 'a7=7', 'a8=8', 'a8=a', 'b1=b', 'b8=b', 'c1=c', 'c8=c', 'd1=d', 'd8=d', 'e1=e', 'e8=e', 'f1=f', 'f8=f', 'g1=g', 'g8=g', 'h1=1', 'h1=h', 'h2=2', 'h7=7', 'h8=8', 'h8=h'].sort(),
    );
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(overlap(all[i].box, all[j].box), `${all[i].square}:${all[i].text} over ${all[j].square}:${all[j].text}`).toBe(false);
    await testInfo.attach(`markings-${viewport.width}x${viewport.height}`, { path: await shot(page, testInfo.outputPath(`markings-${viewport.width}x${viewport.height}.png`)), contentType: 'image/png' });

    // White's turn: a capture on offer, and a finger on the far rank.
    await move(page, 'e2e4', 'd7d5');
    await square(page, 'e4').click();
    expect(await placed(page, 'd5')).toMatchObject({ turned: false, inside: true });
    expect(await placed(page, 'e5')).toMatchObject({ turned: false, inside: true });
    await touchDown(page, 'a8');
    expect(await bubbleAt(page, 'a8')).toMatchObject({ text: 'a8', turned: false, side: 'above', onScreen: true });
    await testInfo.attach(`markings-white-${viewport.width}x${viewport.height}`, { path: await shot(page, testInfo.outputPath(`markings-white-${viewport.width}x${viewport.height}.png`)), contentType: 'image/png' });
    await square(page, 'd5').click();

    // Black's turn: a capture on offer, and a finger on the near rank.
    await square(page, 'd8').click();
    expect(await placed(page, 'd5')).toMatchObject({ turned: true, inside: true });
    expect(await placed(page, 'd6')).toMatchObject({ turned: true, inside: true });
    await touchDown(page, 'h1');
    const low = await bubbleAt(page, 'h1');
    expect(low).toMatchObject({ text: 'h1', turned: true, side: 'below', onScreen: true });
    await testInfo.attach(`markings-black-${viewport.width}x${viewport.height}`, { path: await shot(page, testInfo.outputPath(`markings-black-${viewport.width}x${viewport.height}.png`)), contentType: 'image/png' });
    // The bubble does not block the tap: the capture still lands on the real square.
    await square(page, 'd5').click();
    await expect(square(page, 'd5')).toHaveAccessibleName('d5, black queen');
    await fits(page);
  });
}
