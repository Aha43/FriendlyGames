// Log out (#174) through the real pages and the real backend: the credential stops working on the
// server, the browser forgets the account, other tabs follow, other browsers stay signed in, and
// what belongs to the browser (a game played on one device) stays. Throwaway players only.
import type { Page } from '@playwright/test';
import { expect, lobbyLoaded, lobbyTab, openTable, test, uniqueName } from './fixtures';

const Q = '?types=chess,chess960,yatzy&contract=3';
type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Player {
  name: string;
  email: string;
  id: string;
  credential: string;
}
async function player(api: Api, base: string, run: string): Promise<Player> {
  const name = uniqueName(base);
  const email = `${base.toLowerCase()}-${run}@example.test`;
  const entered = await api('POST', '/players', { data: { email, displayName: name }, expect: 201 });
  return { name, email, id: entered.player.id, credential: entered.deviceCredential };
}
async function game(api: Api, host: Player, guest: Player): Promise<string> {
  const { challenge } = await api('POST', `/challenges${Q}`, { credential: host.credential, data: { requestId: crypto.randomUUID(), type: 'chess', friendPlayerId: guest.id }, expect: 201 });
  return (await api('POST', `/challenges/${challenge.id}/accept${Q}`, { credential: guest.credential, expect: 200 })).game.id;
}
async function connect(api: Api, a: Player, b: Player) {
  const { invitation } = await api('POST', '/friend-invitations', { credential: a.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
  await api('POST', '/friend-invitations/accept', { credential: b.credential, data: { token: invitation.token }, expect: 200 });
}
/** Enter an email on the entry page, as a person does. */
async function enter(page: Page, email: string) {
  await page.getByLabel('Your email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await lobbyLoaded(page);
}
const entryPage = (page: Page) => page.getByLabel('Your email');
const details = (page: Page, name: string) => page.getByRole('button', { name: `Your details, ${name}` });
/** The credential the page holds. Read to ask the server about it afterwards; never printed. */
const heldCredential = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('friendlygames.identity') ?? 'null')?.credential as string | undefined);
const stored = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + location.href);

test('log out: the server ends this browser’s credential, other tabs follow, another browser stays signed in, and the next player gets their own games', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const arne = await player(api, 'Arne', run);
  const harald = await player(api, 'Harald', run);
  const berit = await player(api, 'Berit', run);
  await connect(api, arne, harald);
  await connect(api, berit, harald);
  const arnesGame = await game(api, arne, harald);
  const beritsGame = await game(api, berit, harald);

  // Arne's laptop: two tabs of one browser. His phone: another browser, with a credential of its own.
  const laptop = await openContext('arne-laptop');
  const tab = await laptop.newPage();
  await tab.goto('/#/');
  await enter(tab, arne.email);
  const ended = (await heldCredential(tab))!;
  expect(ended).not.toBe(arne.credential);
  const phone = await (await openContext('arne-phone')).newPage();
  await phone.goto('/#/');
  await enter(phone, arne.email);
  const phoneCredential = (await heldCredential(phone))!;

  // Something of the browser's own: a move on one device.
  await tab.goto('/#/local');
  await tab.getByRole('gridcell', { name: 'e2, white pawn' }).click();
  await tab.getByRole('gridcell', { name: /^e4/ }).click();
  await expect(tab.getByRole('status')).toHaveText('Black to move');
  const localSave = await tab.evaluate(() => localStorage.getItem('friendlygames.localChess'));
  expect(localSave).toContain('e2e4');

  // The second tab sits on Arne's game.
  const other = await laptop.newPage();
  await openTable(other, `/#/game/${arnesGame}`);

  // Log out, from his own details, by keyboard.
  await tab.goto('/#/');
  await lobbyLoaded(tab);
  await details(tab, arne.name).focus();
  await tab.keyboard.press('Enter');
  const dialog = tab.getByRole('dialog');
  await expect(dialog).toContainText('It is not a lock: anyone who enters your email here can open your games.');
  await expect(dialog.getByRole('button', { name: 'Delete profile…' })).toBeVisible();
  expect(await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await dialog.getByRole('button', { name: 'Log out' }).focus();
  await tab.keyboard.press('Enter');

  await expect(entryPage(tab)).toBeVisible();
  await expect(tab.getByRole('status')).toContainText('You are logged out. This browser has forgotten you, and its sign-in no longer works anywhere.');
  expect(new URL(tab.url()).hash).toBe('#/');
  await expect(entryPage(tab)).toHaveValue('');
  const left = await stored(tab);
  for (const secret of [ended, arne.id, arne.email, arnesGame]) expect(left).not.toContain(secret);

  // On the server: that credential is ended for reads and writes, and only that one.
  await api('GET', '/me', { credential: ended, expect: 401 });
  await api('GET', `/games${Q}`, { credential: ended, expect: 401 });
  await api('POST', `/games/${arnesGame}/actions${Q}`, { credential: ended, data: { requestId: crypto.randomUUID(), expectedRevision: 0, action: { type: 'resign' } }, expect: 401 });
  await api('POST', '/logout', { credential: ended, expect: 401 });
  await api('GET', '/me', { credential: phoneCredential, expect: 200 });
  await api('GET', '/me', { credential: arne.credential, expect: 200 });
  // Nothing was resigned or deleted.
  expect((await api('GET', `/games/${arnesGame}${Q}`, { credential: harald.credential, expect: 200 })).game.status).toBe('active');

  // The other tab of this browser has left Arne's game and its address.
  await expect(entryPage(other)).toBeVisible();
  expect(new URL(other.url()).hash).toBe('#/');
  // The phone is still Arne, also after a reload.
  await phone.reload();
  await lobbyLoaded(phone);
  await expect(details(phone, arne.name)).toBeVisible();

  // A reload stays signed out; the game on one device is still there.
  await tab.reload();
  await expect(entryPage(tab)).toBeVisible();
  await expect(tab.getByRole('status')).toHaveCount(0);
  expect(await tab.evaluate(() => localStorage.getItem('friendlygames.localChess'))).toBe(localSave);

  // Berit enters here: her own games, and the other tab shows her too. Nothing of Arne's.
  await enter(tab, berit.email);
  await expect(details(tab, berit.name)).toBeVisible();
  await expect(lobbyTab(tab, 'Needs you')).toHaveAttribute('aria-selected', 'true');
  await expect(tab.locator(`a.game-link[href="#/game/${beritsGame}"]`)).toBeVisible();
  await expect(tab.locator(`a.game-link[href="#/game/${arnesGame}"]`)).toHaveCount(0);
  await expect(details(other, berit.name)).toBeVisible();

  // Arne's game by its old address, as Berit: not hers to open.
  await tab.goto(`/#/game/${arnesGame}`);
  await expect(tab.getByRole('main')).not.toContainText(arne.name);

  // Berit logs out, Arne enters again: the same player, his game, a new credential.
  await tab.goto('/#/');
  await lobbyLoaded(tab);
  await details(tab, berit.name).click();
  await tab.getByRole('dialog').getByRole('button', { name: 'Log out' }).click();
  await expect(entryPage(tab)).toBeVisible();
  await enter(tab, arne.email);
  await expect(details(tab, arne.name)).toBeVisible();
  await expect(tab.locator(`a.game-link[href="#/game/${arnesGame}"]`)).toBeVisible();
  const again = (await heldCredential(tab))!;
  expect(again).not.toBe(ended);
  await api('GET', '/me', { credential: ended, expect: 401 });
  await api('GET', '/me', { credential: again, expect: 200 });
});

test('log out when the server cannot be reached: the browser forgets the player and says the sign-in could not be confirmed as ended', async ({ openContext, api }, testInfo) => {
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const arne = await player(api, 'Arne', run);
  const page = await (await openContext('arne')).newPage();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/#/');
  await enter(page, arne.email);
  const held = (await heldCredential(page))!;

  let asked = 0;
  await page.route('**/logout**', (route) => {
    asked++;
    return route.abort('internetdisconnected');
  });
  await details(page, arne.name).click();
  const dialog = page.getByRole('dialog');
  const button = dialog.getByRole('button', { name: 'Log out' });
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await button.click();

  await expect(entryPage(page)).toBeVisible();
  const told = page.getByRole('status');
  await expect(told).toContainText('You are logged out here: this browser has forgotten you.');
  await expect(told).toContainText('we couldn’t confirm that this browser’s sign-in was ended');
  expect(asked).toBe(1);
  expect(await stored(page)).not.toContain(held);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  // What it says is true: the server never heard, and the credential still works.
  await api('GET', '/me', { credential: held, expect: 200 });

  // It is still said after a reload, until dismissed; nothing is sent again by itself.
  await page.reload();
  await expect(page.getByRole('status')).toContainText('we couldn’t confirm that this browser’s sign-in was ended');
  await page.getByRole('status').getByRole('button', { name: 'OK' }).click();
  await expect(page.getByRole('status')).toHaveCount(0);
  await page.reload();
  await expect(entryPage(page)).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
  expect(asked).toBe(1);
});
