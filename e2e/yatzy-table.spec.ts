// The Yatzy table's turn controls (#159): dice, Throw and Score stay at hand while the card is
// read. Independent browsers against the real backend with throwaway players. The server rolls
// the dice, so the journeys read what was thrown and check it against the API.
import type { BrowserContext, Page } from '@playwright/test';
import { scoreRow, type Die } from '../supabase/functions/_shared/yatzy/rules';
import { expect, LOAD_BUDGET, openSection, openTable, test, uniqueName } from './fixtures';

const SYNC = { timeout: LOAD_BUDGET };
// Level 3: reads a table someone has resigned from, and may resign.
const NEW_SITE = '?types=chess,chess960,yatzy&contract=3';
type Api = (method: 'GET' | 'POST', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Friend {
  name: string;
  id: string;
  credential: string;
  page: Page;
}

async function friend(api: Api, context: BrowserContext, base: string, run: string, name = uniqueName(base)): Promise<Friend> {
  const entered = await api('POST', '/players', { data: { email: `${base.toLowerCase()}-${run}@example.test`, displayName: name }, expect: 201 });
  const identity = { playerId: entered.player.id, displayName: name, credential: entered.deviceCredential };
  await context.addInitScript((saved) => localStorage.setItem('friendlygames.identity', JSON.stringify(saved)), identity);
  return { name, id: entered.player.id, credential: entered.deviceCredential, page: await context.newPage() };
}

/** A Yatzy table of the host and these guests, in that order, made friends and seated through the API. */
async function yatzyTable(api: Api, host: Friend, guests: Friend[], mode: 'forced' | 'free'): Promise<string> {
  for (const guest of guests) {
    const { invitation } = await api('POST', '/friend-invitations', { credential: host.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
    await api('POST', '/friend-invitations/accept', { credential: guest.credential, data: { token: invitation.token }, expect: 200 });
  }
  const { challenge } = await api('POST', `/challenges${NEW_SITE}`, {
    credential: host.credential,
    data: { requestId: crypto.randomUUID(), type: 'yatzy', mode, friendPlayerIds: guests.map((g) => g.id) },
    expect: 201,
  });
  let started = null;
  for (const guest of guests) started = (await api('POST', `/challenges/${challenge.id}/accept${NEW_SITE}`, { credential: guest.credential, expect: 200 })).game;
  return started.id;
}

const tableOf = async (api: Api, who: Friend, gameId: string) => (await api('GET', `/games/${gameId}${NEW_SITE}`, { credential: who.credential, expect: 200 })).game;
const act = async (api: Api, who: Friend, gameId: string, action: unknown) => {
  const game = await tableOf(api, who, gameId);
  return (await api('POST', `/games/${gameId}/actions${NEW_SITE}`, { credential: who.credential, data: { requestId: crypto.randomUUID(), expectedRevision: game.revision, action }, expect: 200 })).game;
};
const runId = (project: string) => `${Date.now()}-${project}-${crypto.randomUUID().slice(0, 8)}`;
const longName = (letter: string) => `${letter.repeat(27)}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`; // 40 characters, the limit
const tray = (page: Page) => page.getByRole('group', { name: 'Your dice', exact: true });
const bar = (page: Page) => page.getByRole('group', { name: 'Your turn', exact: true });
const miniDice = (page: Page) => page.getByRole('group', { name: 'Dice in the turn bar' });
const trayDice = async (page: Page): Promise<Die[]> =>
  tray(page).getByRole('button').evaluateAll((buttons) => buttons.map((button) => Number(button.getAttribute('aria-label')!.split(': ')[1]))) as Promise<Die[]>;
const pressed = (group: ReturnType<typeof tray>) => group.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-pressed') === 'true'));
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
const scrollers = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll('main *')].filter((el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1).map((el) => el.className));
/** Where an element is on the screen right now. */
const onScreen = async (target: ReturnType<typeof bar>) => {
  const box = (await target.boundingBox())!;
  return { top: Math.round(box.y), bottom: Math.round(box.y + box.height), height: Math.round(box.height) };
};

test('Free, four players, 320 by 640: the whole turn from the pinned bar while reading the card; a lost throw is retried there, once', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const host = await friend(api, await openContext('arne'), 'Arne', run, longName('W'));
  const guests = [await friend(api, await openContext('harald'), 'Harald', run, longName('M')), await friend(api, await openContext('william'), 'William', run), await friend(api, await openContext('oystein'), 'Oystein', run)];
  const gameId = await yatzyTable(api, host, guests, 'free');
  const page = host.page;
  await page.setViewportSize({ width: 320, height: 640 });
  await openTable(page, `/#/game/${gameId}`);
  await expect(page.getByRole('status')).toHaveText('Your turn: throw the dice');
  await expect(page.getByText('Yatzy · Free')).toBeVisible();

  // Before the first throw there is one thing to do, under the dice. No bar yet.
  await expect(bar(page)).toHaveCount(0);
  await fits(page);
  await page.getByRole('button', { name: 'Throw the dice' }).click();
  await expect(page.getByText(/^Throw 1 of 3/)).toBeVisible();
  const first = await trayDice(page);

  // Now the bar is pinned at the bottom of the screen with the one Throw and the one Score.
  await expect(bar(page)).toBeVisible();
  await expect(page.getByRole('button', { name: /throw/i })).toHaveCount(1);
  await expect(bar(page).getByRole('button', { name: 'Throw all five again' })).toBeEnabled();
  await expect(bar(page).getByRole('button', { name: 'Pick a row' })).toBeDisabled();
  await expect(miniDice(page)).toHaveCount(0); // the tray is in sight: its dice are not doubled
  expect((await onScreen(bar(page))).bottom).toBeLessThanOrEqual(640);
  await fits(page);

  // Reading the card: the tray scrolls away, the bar stays put, and the dice come to the bar.
  // (Into the card; at its very end the bar rests in its own place under it.)
  await page.getByRole('row', { name: /^Sum/ }).evaluate((row) => row.scrollIntoView({ block: 'center' }));
  await expect(miniDice(page)).toBeVisible();
  await expect(tray(page)).not.toBeInViewport();
  const pinned = await onScreen(bar(page));
  expect(pinned.bottom).toBeLessThanOrEqual(640);
  expect(pinned.bottom).toBeGreaterThanOrEqual(640 - 24);
  expect(pinned.height).toBeLessThanOrEqual(190); // it leaves the card most of the screen
  expect(await miniDice(page).getByRole('button').evaluateAll((buttons) => buttons.map((button) => Number(button.getAttribute('aria-label')!.split(': ')[1])))).toEqual(first);
  for (const box of await miniDice(page).getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
  await fits(page);
  expect(await scrollers(page)).toEqual([]); // the page is the only thing that scrolls

  // Keep two dice from the bar, by keyboard, without going back up.
  await miniDice(page).getByRole('button', { name: /^Die 1:/ }).focus();
  await page.keyboard.press('Space');
  await miniDice(page).getByRole('button', { name: /^Die 4:/ }).focus();
  await page.keyboard.press('Enter');
  expect(await pressed(miniDice(page))).toEqual([true, false, false, true, false]);
  expect(await pressed(tray(page))).toEqual([true, false, false, true, false]);
  await expect(tray(page)).not.toBeInViewport();

  // The throw is made and saved, but its answer is lost (reads too, so polling cannot settle it first).
  await page.route('**/game-api/games/*/actions?*', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.route('**/game-api/games/*', (route) => (route.request().method() === 'GET' ? route.abort('connectionreset') : route.fallback()));
  await bar(page).getByRole('button', { name: 'Keep 2, throw 3 again' }).click();
  const alert = bar(page).getByRole('alert');
  await expect(alert).toContainText('Couldn’t confirm whether your throw was saved', SYNC);
  // The outcome is in the bar, on screen where the player is; nothing new can be done anywhere.
  await expect(alert).toBeInViewport();
  await expect(bar(page).getByRole('button', { name: 'Retry' })).toBeInViewport();
  await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t confirm' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /throw|^Score|pick a row/i })).toHaveCount(0);
  for (const disabled of await page.locator('.mini-die, .die, .scorecard-pick').evaluateAll((els) => els.map((el) => (el as HTMLButtonElement).disabled))) expect(disabled).toBe(true);
  expect((await onScreen(bar(page))).bottom).toBeLessThanOrEqual(640);
  await fits(page);
  const saved = await tableOf(api, guests[0], gameId);
  expect(saved.yatzy.turn).toMatchObject({ throws: 2, kept: [0, 3] });
  expect([saved.yatzy.turn.dice[0], saved.yatzy.turn.dice[3]]).toEqual([first[0], first[3]]);

  // Retry, from the bar: the same throw, not another one.
  await page.unroute('**/game-api/games/*/actions?*');
  await page.unroute('**/game-api/games/*');
  await bar(page).getByRole('button', { name: 'Retry' }).click();
  await expect(bar(page).getByRole('alert')).toHaveCount(0, SYNC);
  await expect(page.getByText(/^Throw 2 of 3/)).toBeAttached();
  const second = (await tableOf(api, guests[0], gameId)).yatzy.turn;
  expect(second).toMatchObject({ throws: 2, dice: saved.yatzy.turn.dice, kept: [0, 3] });
  expect(await pressed(miniDice(page))).toEqual([true, false, false, true, false]); // what the server kept stays held

  // Pick a row low on the card and score it from the bar. A focused row is never under the bar.
  const yatzy = scoreRow('yatzy', second.dice);
  const pick = page.getByRole('button', { name: `Yatzy: would score ${yatzy}` });
  await pick.focus();
  await page.keyboard.press('Space');
  expect((await pick.boundingBox())!.y + (await pick.boundingBox())!.height).toBeLessThanOrEqual((await onScreen(bar(page))).top);
  const score = bar(page).getByRole('button', { name: `Score ${yatzy} in Yatzy` });
  await expect(score).toContainText(`Score ${yatzy}`);
  await expect(bar(page).getByText('Banks 1 throw for later.')).toBeVisible();
  await fits(page);
  await score.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toHaveText(`${guests[0].name}’s turn`, SYNC);
  await expect(bar(page)).toHaveCount(0);
  const after = await tableOf(api, host, gameId);
  expect(after.yatzy.players[0]).toMatchObject({ scores: { yatzy }, tokens: 1 }); // scored once, one throw banked once
  // Four long columns still fit, and the names are whole below the card for anyone who resigned.
  await fits(page);
  await expect(page.getByRole('columnheader')).toHaveCount(5);
});

test('choices not yet sent: kept through someone else’s resignation, gone with a reload, which shows what the server holds', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const host = await friend(api, await openContext('arne'), 'Arne', run);
  const anna = await friend(api, await openContext('harald'), 'Harald', run);
  const ben = await friend(api, await openContext('william'), 'William', run);
  const gameId = await yatzyTable(api, host, [anna, ben], 'free');
  const page = host.page;
  await openTable(page, `/#/game/${gameId}`);
  await page.getByRole('button', { name: 'Throw the dice' }).click();
  await expect(page.getByText(/^Throw 1 of 3/)).toBeVisible();
  const dice = await trayDice(page);
  const wide = page.viewportSize()!.width >= 960;
  // Beside the card on a wide screen nothing is pinned: Throw and Score are under the dice.
  if (wide) {
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByRole('region', { name: /^Yatzy: you with/ }).getByRole('button', { name: 'Throw all five again' })).toBeVisible();
    await expect(page.getByRole('region', { name: /^Yatzy: you with/ }).getByRole('button', { name: 'Pick a row to score' })).toBeDisabled();
  } else {
    await expect(bar(page).getByRole('button', { name: 'Throw all five again' })).toBeVisible();
  }

  await tray(page).getByRole('button', { name: /^Die 2:/ }).click();
  await tray(page).getByRole('button', { name: /^Die 5:/ }).click();
  const chance = scoreRow('chance', dice);
  await page.getByRole('button', { name: `Chance: would score ${chance}` }).click();
  const score = page.getByRole('button', { name: `Score ${chance} in Chance` });
  await expect(score).toBeEnabled();

  // Ben resigns from his own device while the host is choosing. The table moves on; the choices do not.
  await act(api, ben, gameId, { type: 'resign' });
  await expect(page.getByText(`Resigned: ${ben.name}.`, { exact: false })).toBeVisible(SYNC);
  expect(await pressed(tray(page))).toEqual([false, true, false, false, true]);
  await expect(page.getByRole('button', { name: `Chance: would score ${chance}` })).toHaveAttribute('aria-pressed', 'true');
  await expect(score).toBeEnabled();
  // So do opening and closing the sections under the card.
  await openSection(page, 'Table');
  await openSection(page, 'How this Yatzy works');
  await expect(page.getByText(/Free: score any empty row you like\./)).toBeVisible();
  expect(await pressed(tray(page))).toEqual([false, true, false, false, true]);

  // A reload asks the server: the dice and the throw are there, the unsent choices are not.
  await page.reload();
  await expect(page.getByText(/^Throw 1 of 3/)).toBeVisible(SYNC);
  expect(await trayDice(page)).toEqual(dice);
  expect(await pressed(tray(page))).toEqual([false, false, false, false, false]);
  await expect(page.getByRole('button', { name: `Chance: would score ${chance}` })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: /^Score/ })).toHaveCount(0);
  expect((await tableOf(api, anna, gameId)).yatzy.turn).toMatchObject({ throws: 1, dice, kept: [] });

  // Picked again and scored: once.
  await page.getByRole('button', { name: `Chance: would score ${chance}` }).click();
  await page.getByRole('button', { name: `Score ${chance} in Chance` }).click();
  await expect(page.getByRole('status')).toHaveText(`${anna.name}’s turn`, SYNC);
  expect((await tableOf(api, anna, gameId)).yatzy.players[0].scores).toEqual({ chance });
});

test('Forced on a phone: Throw and Score together under the dice, the next row marked, nothing pinned; a watcher has no controls', async ({ openContext, api }, testInfo) => {
  const run = runId(testInfo.project.name);
  const host = await friend(api, await openContext('arne'), 'Arne', run);
  const anna = await friend(api, await openContext('harald'), 'Harald', run);
  const gameId = await yatzyTable(api, host, [anna], 'forced');
  const page = host.page;
  await page.setViewportSize({ width: 320, height: 640 });
  await openTable(page, `/#/game/${gameId}`);
  await openTable(anna.page, `/#/game/${gameId}`);
  await page.getByRole('button', { name: 'Throw the dice' }).click();
  await expect(page.getByText(/^Throw 1 of 3/)).toBeVisible();
  const ones = scoreRow('ones', await trayDice(page));
  const top = page.getByRole('region', { name: /^Yatzy: you with/ });
  await expect(bar(page)).toHaveCount(0);
  const throwAgain = top.getByRole('button', { name: 'Throw all five again' });
  const score = top.getByRole('button', { name: `Score ${ones} in Ones` });
  // Side by side, on the first screen with the dice.
  expect(Math.abs((await throwAgain.boundingBox())!.y - (await score.boundingBox())!.y)).toBeLessThanOrEqual(2);
  expect((await score.boundingBox())!.y + (await score.boundingBox())!.height).toBeLessThanOrEqual(640);
  await expect(page.locator('tr.scorecard-next')).toHaveCount(1);
  await expect(page.locator('tr.scorecard-next')).toContainText('Ones');
  await fits(page);

  // Anna watches: the dice as saved, no controls of any kind.
  await expect(anna.page.getByRole('group', { name: `${host.name}’s dice` })).toBeVisible(SYNC);
  await expect(anna.page.getByRole('button', { name: /throw|^Score|pick a row|would score/i })).toHaveCount(0);
  await expect(bar(anna.page)).toHaveCount(0);

  await score.click();
  await expect(page.getByRole('status')).toHaveText(`${anna.name}’s turn`, SYNC);
  await expect(anna.page.getByRole('status')).toHaveText('Your turn: throw the dice', SYNC);
});
