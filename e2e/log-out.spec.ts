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

// Found in review of #180. An answer held back while another tab of the same browser lets
// someone else in: when it arrives, it is the earlier player's and changes nothing.
test('answers that arrive after the browser changed hands: a late email entry replaces nobody, and a late friend-link acceptance is not shown to the next player', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const arne = await player(api, 'Arne', run);
  const berit = await player(api, 'Berit', run);
  const harald = await player(api, 'Harald', run);
  const browser = await openContext('shared');
  const tab = await browser.newPage();
  const other = await browser.newPage();

  // 1. Arne's entry is answered by the server, but the answer is held on its way to the page.
  let release!: () => void;
  const held = new Promise<void>((go) => (release = go));
  let issued = '';
  await tab.route('**/players', async (route) => {
    const response = await route.fetch();
    issued = (await response.json()).deviceCredential;
    await held;
    await route.fulfill({ response });
  });
  await tab.goto('/#/');
  await tab.getByLabel('Your email').fill(arne.email);
  await tab.getByRole('button', { name: 'Continue' }).click();
  await expect.poll(() => issued).not.toBe('');

  // Meanwhile Berit enters in the other tab.
  await other.goto('/#/');
  await enter(other, berit.email);
  const berits = (await heldCredential(other))!;
  await expect(details(tab, berit.name)).toBeVisible(); // the first tab followed

  release();
  // Berit stays, in both tabs and in storage; Arne's late credential is held by nobody and ended.
  await expect(async () => {
    await api('GET', '/me', { credential: issued, expect: 401 });
  }).toPass({ timeout: 15_000 });
  expect(await heldCredential(tab)).toBe(berits);
  expect(await stored(tab)).not.toContain(issued);
  await tab.reload();
  await lobbyLoaded(tab);
  await expect(details(tab, berit.name)).toBeVisible();
  await api('GET', '/me', { credential: berits, expect: 200 });
  await tab.unroute('**/players');

  // 2. Berit logs out; Arne enters and opens Harald's friend link. His acceptance reaches the
  // server, and its answer is held.
  await details(tab, berit.name).click();
  await tab.getByRole('dialog').getByRole('button', { name: 'Log out' }).click();
  await expect(entryPage(tab)).toBeVisible();
  await enter(tab, arne.email);
  const { invitation } = await api('POST', '/friend-invitations', { credential: harald.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
  let releaseAccept!: () => void;
  const heldAccept = new Promise<void>((go) => (releaseAccept = go));
  let accepted = false;
  await tab.route('**/friend-invitations/accept**', async (route) => {
    const response = await route.fetch();
    accepted = response.ok();
    await heldAccept;
    await route.fulfill({ response });
  });
  await tab.goto(`/#/friend/${invitation.token}`);
  await tab.getByRole('button', { name: `Accept and connect with ${harald.name}` }).click();
  await expect.poll(() => accepted).toBe(true);

  // Meanwhile, in the other tab: Arne logs out and Berit enters.
  await other.goto('/#/');
  await lobbyLoaded(other);
  await details(other, arne.name).click();
  await other.getByRole('dialog').getByRole('button', { name: 'Log out' }).click();
  await expect(entryPage(other)).toBeVisible();
  await enter(other, berit.email);
  await expect(details(tab, berit.name)).toBeVisible();

  releaseAccept();
  // Berit is not told she is connected: the link was used by Arne, and the page, started over
  // for her, says what the server says to her.
  await expect(tab.getByRole('main')).not.toContainText(`You and ${harald.name} are connected`);
  await expect(tab.getByRole('button', { name: `Accept and connect with ${harald.name}` })).toHaveCount(0);
  await expect(tab.getByRole('main')).toContainText(/no longer|already|used/i);
  // And it is true: Harald is Arne's friend, not Berit's.
  const friendsOf = async (credential: string) => (await api('GET', '/opponents?friends=1', { credential, expect: 200 })).opponents.map((o: { id: string }) => o.id);
  expect(await friendsOf(arne.credential)).toContain(harald.id);
  expect(await friendsOf((await heldCredential(tab))!)).not.toContain(harald.id);
});
