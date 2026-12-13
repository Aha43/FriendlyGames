// The four seasons of the park (#140), on desktop and phone. The scene is decoration: these
// journeys check that it follows Oslo's calendar, that changing it never touches a game in
// progress, and that Chess, Fischer Random and Yatzy stay usable in front of all four.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, openTable, test, uniqueName } from './fixtures';

const SEASONS = ['winter', 'spring', 'summer', 'autumn'] as const;
const NEW = '?types=chess,chess960,yatzy&contract=3';
type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const scene = (page: Page) => page.locator('.backdrop');
const square = (page: Page, name: string) => page.locator(`[data-square="${name}"]`);
const foreground = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
const fits = async (page: Page, where: string) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth), where).toBeLessThanOrEqual(page.viewportSize()!.width);
/** A mark on the page itself: gone if the page was loaded again. */
const mark = (page: Page) => page.evaluate(() => void ((window as unknown as { sameLoad: boolean }).sameLoad = true));
const marked = (page: Page) => page.evaluate(() => (window as unknown as { sameLoad?: boolean }).sameLoad === true);

test('December shows winter; a season that changes while a piece is picked up leaves the move alone', async ({ page }) => {
  // 13 December: winter, with nothing asked for in the address.
  await page.clock.setFixedTime(new Date('2026-12-13T12:00:00Z'));
  await page.goto('/#/local');
  await expect(scene(page)).toHaveAttribute('data-season', 'winter');
  await expect(page.getByRole('navigation', { name: 'Season preview' })).toHaveCount(0);

  // The last minute of November in Oslo. A piece is picked up; midnight passes with the page in view.
  await page.clock.setFixedTime(new Date('2026-11-30T22:59:30Z'));
  await page.reload();
  await expect(scene(page)).toHaveAttribute('data-season', 'autumn');
  await square(page, 'e2').click();
  await square(page, 'e4').click();
  await square(page, 'g8').click();
  await expect(square(page, 'g8')).toHaveAttribute('aria-selected', 'true');
  await mark(page);
  await page.clock.setFixedTime(new Date('2026-11-30T23:00:30Z'));
  await expect(scene(page)).toHaveAttribute('data-season', 'autumn');

  // Back in the foreground it is December. The picked-up knight is still picked up and moves.
  await foreground(page);
  await expect(scene(page)).toHaveAttribute('data-season', 'winter');
  await expect(square(page, 'g8')).toHaveAttribute('aria-selected', 'true');
  await square(page, 'f6').click();
  await expect(page.getByRole('status')).toHaveText('White to move');
  expect(await marked(page)).toBe(true);

  // The saved game knows nothing of seasons, and no season is saved beside it.
  const saved = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(saved).not.toMatch(/season|winter|autumn/i);
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('White to move');
  await expect(scene(page)).toHaveAttribute('data-season', 'winter');
});

test('previewing: every season on request, switched during a game without touching it, and gone with Today', async ({ page }, testInfo) => {
  if (testInfo.project.name === 'phone') await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.setFixedTime(new Date('2027-07-01T12:00:00Z'));
  await page.goto('/?season=winter#/local');
  await expect(scene(page)).toHaveAttribute('data-season', 'winter');
  await square(page, 'e2').click();
  await square(page, 'e4').click();
  await expect(page.getByRole('status')).toHaveText('Black to move');
  await square(page, 'b8').click();
  await mark(page);

  const preview = page.getByRole('navigation', { name: 'Season preview' });
  for (const [name, season] of [['Spring', 'spring'], ['Summer', 'summer'], ['Autumn', 'autumn'], ['Winter', 'winter']] as const) {
    await preview.getByRole('button', { name }).click();
    await expect(scene(page)).toHaveAttribute('data-season', season);
    await expect(preview.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    await expect(square(page, 'b8')).toHaveAttribute('aria-selected', 'true');
    await fits(page, season);
    // The whole control is on the page, also at 320 px.
    const box = (await preview.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
  expect(page.url()).toContain('?season=winter#/local');

  // The picked-up knight still moves; the page was never loaded again.
  await square(page, 'c6').click();
  await expect(page.getByRole('status')).toHaveText('White to move');
  expect(await marked(page)).toBe(true);

  // Today: the date decides again, the address is clean and nothing was kept anywhere.
  await preview.getByRole('button', { name: 'Today' }).click();
  await expect(scene(page)).toHaveAttribute('data-season', 'summer');
  await expect(preview).toHaveCount(0);
  expect(new URL(page.url()).search).toBe('');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))).not.toMatch(/season/i);
  await page.reload();
  await expect(scene(page)).toHaveAttribute('data-season', 'summer');
  await expect(page.getByRole('status')).toHaveText('White to move');
});

test('reduced motion: nothing drifts in any season', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const season of SEASONS) {
    await page.goto(`/?season=${season}#/local`);
    await expect(scene(page)).toHaveAttribute('data-season', season);
    await expect(page.locator('.falling-leaves')).toBeHidden();
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload();
  await expect(page.locator('.falling-leaf').first()).toBeVisible();
});

interface Friend {
  name: string;
  id: string;
  credential: string;
  email: string;
  context: BrowserContext;
}

async function friend(api: Api, context: BrowserContext, base: string, run: string): Promise<Friend> {
  // As long as a name may be: 40 characters.
  const name = uniqueName(base.padEnd(27, 'x'));
  const email = `${base.toLowerCase()}-${run}@example.test`;
  const entered = await api('POST', '/players', { data: { email, displayName: name }, expect: 201 });
  const identity = { playerId: entered.player.id, displayName: name, credential: entered.deviceCredential };
  await context.addInitScript((saved) => localStorage.setItem('friendlygames.identity', JSON.stringify(saved)), identity);
  return { name, id: entered.player.id, credential: entered.deviceCredential, email, context };
}

async function chess(api: Api, host: Friend, guest: Friend, type: 'chess' | 'chess960') {
  const made = await api('POST', `/games${NEW}`, { credential: host.credential, data: { friendEmail: guest.email, type }, expect: 201 });
  await api('POST', `/invitations/redeem${NEW}`, { credential: guest.credential, data: { token: made.invitation.token }, expect: 200 });
  return made.game.id as string;
}

test('Chess, Fischer Random and Yatzy with the longest names, in front of all four seasons', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const host = await friend(api, await openContext('arne'), 'Wilhelmina-Bartholomew', run);
  const guest = await friend(api, await openContext('harald'), 'Maximilian-Fitzgerald', run);
  const third = await friend(api, await openContext('ingrid'), 'Evangeline-Montgomery', run);
  expect(host.name).toHaveLength(40);

  const chessId = await chess(api, host, guest, 'chess');
  const fischerId = await chess(api, host, guest, 'chess960');
  await chess(api, host, third, 'chess'); // so that the host may seat the third player
  const table = await api('POST', `/games${NEW}`, {
    credential: host.credential,
    data: { type: 'yatzy', mode: 'free', friendPlayerIds: [guest.id, third.id], requestId: crypto.randomUUID() },
    expect: 201,
  });
  const yatzyId = table.game.id as string;

  const page = await host.context.newPage();
  if (testInfo.project.name === 'phone') await page.setViewportSize({ width: 320, height: 640 });
  const width = page.viewportSize()!.width;

  for (const season of SEASONS) {
    for (const id of [chessId, fischerId]) {
      await openTable(page, `/?season=${season}#/game/${id}`);
      await expect(scene(page)).toHaveAttribute('data-season', season);
      const board = (await page.getByRole('grid', { name: 'Chess board' }).boundingBox())!;
      expect(board.x, `${season} board`).toBeGreaterThanOrEqual(0);
      expect(board.x + board.width, `${season} board`).toBeLessThanOrEqual(width);
      // Big enough to hit a square with a finger at 320 px.
      expect(board.width / 8, `${season} square`).toBeGreaterThanOrEqual(30);
      await fits(page, `${season} chess`);
    }
    await openTable(page, `/?season=${season}#/game/${yatzyId}`);
    await expect(scene(page)).toHaveAttribute('data-season', season);
    await expect(page.getByRole('button', { name: 'Throw the dice' })).toBeVisible();
    await fits(page, `${season} yatzy`);
  }

  // A throw at the Yatzy table, then every season in turn: the dice and the turn stay as they are.
  await page.getByRole('button', { name: 'Throw the dice' }).click();
  await expect(page.getByText(/^Throw 1 of 3/)).toBeVisible();
  const dice = page.getByRole('group', { name: 'Your dice' });
  const thrown = await dice.innerText();
  await mark(page);
  const preview = page.getByRole('navigation', { name: 'Season preview' });
  for (const name of ['Winter', 'Spring', 'Summer', 'Autumn']) {
    await preview.getByRole('button', { name }).click();
    await expect(scene(page)).toHaveAttribute('data-season', name.toLowerCase());
    await expect(page.getByText(/^Throw 1 of 3/)).toBeVisible();
    expect(await dice.innerText()).toBe(thrown);
  }
  expect(await marked(page)).toBe(true);
  const stored = (await api('GET', `/games/${yatzyId}${NEW}`, { credential: host.credential, expect: 200 })).game;
  expect(stored.yatzy.turn.throws).toBe(1);

  // A move in chess in the last season looked at.
  await openTable(page, `/?season=winter#/game/${chessId}`);
  await square(page, 'e2').click();
  await preview.getByRole('button', { name: 'Summer' }).click();
  await expect(square(page, 'e2')).toHaveAttribute('aria-selected', 'true');
  await square(page, 'e4').click();
  await expect(page.getByRole('status')).toContainText(guest.name);
});
