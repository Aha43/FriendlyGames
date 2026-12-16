// Resigning from a Yatzy table (#136): independent browsers against the real backend, on desktop
// and phone. Players and tables are made through the API; resigning, playing on and deleting
// are done in the page.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, LOAD_BUDGET, lobbyLoaded, openLobby, openTable, showTab, test, uniqueName, openSection } from './fixtures';

const SYNC = { timeout: LOAD_BUDGET };
const POLLED = { timeout: 20_000 }; // a table refreshes every 4 s while visible
const NEW = '?types=chess,chess960,yatzy&contract=3';
type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Friend {
  name: string;
  id: string;
  credential: string;
  email: string;
  context: BrowserContext;
  page: Page;
}

const runId = (project: string) => `${Date.now()}-${project}-${crypto.randomUUID().slice(0, 8)}`;

async function friend(api: Api, context: BrowserContext, base: string, run: string, name = uniqueName(base)): Promise<Friend> {
  const email = `${base.toLowerCase()}-${run}@example.test`;
  const entered = await api('POST', '/players', { data: { email, displayName: name }, expect: 201 });
  const identity = { playerId: entered.player.id, displayName: name, credential: entered.deviceCredential };
  await context.addInitScript((saved) => localStorage.setItem('friendlygames.identity', JSON.stringify(saved)), identity);
  return { name, id: entered.player.id, credential: entered.deviceCredential, email, context, page: await context.newPage() };
}

/** The host plays chess with each guest, so they can be seated; the guests share nothing else. */
async function seat(api: Api, host: Friend, guests: Friend[], mode: 'free' | 'forced') {
  for (const guest of guests) {
    const chess = await api('POST', `/games${NEW}`, { credential: host.credential, data: { friendEmail: guest.email }, expect: 201 });
    await api('POST', `/invitations/redeem${NEW}`, { credential: guest.credential, data: { token: chess.invitation.token }, expect: 200 });
  }
  const made = await api('POST', `/games${NEW}`, { credential: host.credential, data: { type: 'yatzy', mode, friendPlayerIds: guests.map((g) => g.id) }, expect: 201 });
  return made.game.id as string;
}

const tableOf = async (api: Api, who: Friend, id: string) => (await api('GET', `/games/${id}${NEW}`, { credential: who.credential, expect: 200 })).game;
const stored = async (api: Api, who: Friend, id: string) => {
  const game = await tableOf(api, who, id);
  return { revision: game.revision as number, resigned: (game.yatzy.resigned ?? []) as string[], status: game.status as string, throws: game.yatzy.turn.throws as number };
};
const resignControl = (page: Page) => page.getByRole('button', { name: 'Resign from this table…' });
const confirmation = (page: Page) => page.getByRole('group', { name: 'Confirm resigning from the table' });
const header = (page: Page, name: string) => page.getByRole('columnheader', { name: new RegExp(`^${name}`) });
const fits = async (page: Page, where: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth), where).toBe(320);

test('three players: one resigns off turn after a lost answer, the others play on in the new order, and nothing lets the resigned player act again', async ({
  openContext,
  api,
}, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const host = await friend(api, await openContext('arne'), 'Arne', run);
  const ben = await friend(api, await openContext('harald'), 'Harald', run);
  const anna = await friend(api, await openContext('ingrid'), 'Ingrid', run);
  const id = await seat(api, host, [ben, anna], 'forced');

  // The host is up and has the table open; so has Ben, whose turn it is not.
  await openTable(host.page, `/#/game/${id}`);
  await expect(host.page.getByRole('status')).toHaveText('Your turn: throw the dice');
  await openTable(ben.page, `/#/game/${id}`);
  await expect(ben.page.getByRole('status')).toHaveText(`${host.name}’s turn`);

  // Ben asks to resign, by keyboard. The confirmation says what it means; nothing is sent yet.
  await openSection(ben.page, 'Table');
  await resignControl(ben.page).focus();
  await ben.page.keyboard.press('Enter');
  await expect(confirmation(ben.page)).toContainText('You take no more turns. The scores you have recorded stay on the card, marked Resigned');
  await expect(confirmation(ben.page)).toContainText(`${host.name} and ${anna.name} play on.`);
  await expect(confirmation(ben.page)).not.toContainText('dice');
  expect((await stored(api, ben, id)).resigned).toEqual([]);

  // He confirms; the resignation is saved but its answer is lost. Retry is the same request.
  await ben.page.route('**/game-api/games/*/actions?*', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  await confirmation(ben.page).getByRole('button', { name: 'Resign', exact: true }).focus();
  await ben.page.keyboard.press('Enter');
  await expect(ben.page.getByRole('alert')).toContainText('Couldn’t confirm whether your resignation was saved', SYNC);
  await ben.page.unroute('**/game-api/games/*/actions?*');
  await ben.page.getByRole('button', { name: 'Retry' }).click();
  await expect(ben.page.getByText('You resigned from this table.', { exact: false })).toBeVisible(SYNC);
  expect(await stored(api, ben, id)).toMatchObject({ revision: 1, resigned: ['p2'], status: 'active' });

  // Ben's table is read-only: no throw, no score, no second resignation. Also after a reload,
  // and on a second device of his.
  const readOnly = async (page: Page) => {
    await expect(page.getByText('You resigned from this table.', { exact: false })).toBeVisible(SYNC);
    await expect(page.getByRole('status')).toHaveText(`You resigned. ${host.name}’s turn`);
    await expect(header(page, 'You')).toContainText('Resigned');
    await expect(page.getByRole('button', { name: /Throw|^Score|Resign/ })).toHaveCount(0);
  };
  await readOnly(ben.page);
  await ben.page.reload();
  await readOnly(ben.page);
  const second = await ben.context.newPage();
  await openTable(second, `/#/game/${id}`);
  await readOnly(second);
  await second.close();

  // The host's open table learns of it by itself and plays on: after the host it is Anna, not Ben.
  await expect(header(host.page, ben.name)).toContainText('Resigned', POLLED);
  await host.page.getByRole('button', { name: 'Throw the dice' }).click();
  await host.page.getByRole('button', { name: /^Score \d+ in Ones$/ }).click();
  await expect(host.page.getByRole('status')).toHaveText(`${anna.name}’s turn`, SYNC);
  await openTable(anna.page, `/#/game/${id}`);
  await expect(anna.page.getByRole('status')).toHaveText('Your turn: throw the dice');
  await expect(header(anna.page, ben.name)).toContainText('Resigned');
  await anna.page.getByRole('button', { name: 'Throw the dice' }).click();
  await anna.page.getByRole('button', { name: /^Score \d+ in Ones$/ }).click();
  await expect(anna.page.getByRole('status')).toHaveText(`${host.name}’s turn`, SYNC);

  // In the lobby Ben's table says he resigned; the host's says whose turn it is.
  await openLobby(ben.page);
  await expect(ben.page.locator(`a[href="#/game/${id}"]`)).toContainText(`You resigned. ${host.name}’s turn`);
  // An active table is never deletable, resigned from or not.
  await openTable(ben.page, `/#/game/${id}`);
  await expect(ben.page.getByRole('button', { name: 'Delete game…' })).toHaveCount(0);
  await api('DELETE', `/games/${id}${NEW}&warned=`, { credential: ben.credential, expect: 409 });
  const end = await stored(api, host, id);
  expect(end.resigned).toEqual(['p2']);
  expect(end.status).toBe('active');
});

test('two players: resigning on your turn ends the table at once; the other wins by resignation, and the table can then be deleted', async ({
  openContext,
  api,
}, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const host = await friend(api, await openContext('arne'), 'Arne', run);
  const guest = await friend(api, await openContext('harald'), 'Harald', run);
  const id = await seat(api, host, [guest], 'free');

  await openTable(guest.page, `/#/game/${id}`);
  await openTable(host.page, `/#/game/${id}`);
  // The host throws, then resigns instead of scoring.
  await host.page.getByRole('button', { name: 'Throw the dice' }).click();
  await expect(host.page.getByText(/^Throw 1 of 3/)).toBeVisible(SYNC);
  await openSection(host.page, 'Table');
  await resignControl(host.page).click();
  await expect(confirmation(host.page)).toContainText('The dice you have thrown this turn are not scored.');
  await expect(confirmation(host.page)).toContainText(`${guest.name} is then the last player left, so the table ends and ${guest.name} wins.`);
  await confirmation(host.page).getByRole('button', { name: 'Keep playing' }).click();
  await expect(confirmation(host.page)).toHaveCount(0);
  expect((await stored(api, host, id)).resigned).toEqual([]);
  await openSection(host.page, 'Table');
  await resignControl(host.page).click();
  // Pressed twice in a hurry: one resignation.
  await confirmation(host.page).getByRole('button', { name: 'Resign', exact: true }).dblclick();

  await expect(host.page.getByRole('status')).toHaveText(`Finished. ${guest.name} wins by resignation`, SYNC);
  await expect(host.page.getByText(`${guest.name} wins by resignation: the last player left at the table. Points and banked throws were not compared.`)).toBeVisible();
  await expect(host.page.getByRole('list', { name: 'Final standings' })).toHaveCount(0);
  await expect(host.page.getByRole('list', { name: 'Resigned, without a place:' }).getByRole('listitem')).toHaveText(/^You0 points recorded$/);
  await expect(host.page.getByRole('button', { name: /Throw|^Score|Resign/ })).toHaveCount(0);
  expect(await stored(api, host, id)).toMatchObject({ revision: 2, resigned: ['p1'], status: 'finished' });

  // The guest's open table learns of it by itself.
  await expect(guest.page.getByRole('status')).toHaveText('Finished. You win by resignation', POLLED);
  await expect(guest.page.getByText('You win by resignation: the last player left at the table.', { exact: false })).toBeVisible();
  await expect(header(guest.page, host.name)).toContainText('Resigned');
  await expect(guest.page.getByRole('button', { name: /Throw|Resign/ })).toHaveCount(0);

  // Both find it among their Yatzy results, worded for each.
  await openLobby(guest.page);
  await showTab(guest.page, 'Finished');
  await expect(guest.page.getByRole('list', { name: 'Finished Yatzy tables' }).getByRole('link')).toContainText(['Won']);
  await openLobby(host.page);
  await showTab(host.page, 'Finished');
  const mine = host.page.getByRole('list', { name: 'Finished Yatzy tables' }).getByRole('link');
  await expect(mine).toContainText(['Resigned']);
  await expect(mine).not.toContainText(/1st|2nd|You scored/);

  // The resigned player deletes the finished table, with the usual confirmation. They still
  // share a chess game, so nobody leaves anyone's Play with list.
  await mine.click();
  await openTable(host.page);
  await host.page.getByRole('button', { name: 'Delete game…' }).click();
  const ask = host.page.getByRole('group', { name: 'Confirm deleting this game' });
  await expect(ask.getByText(new RegExp(`^Yatzy table with ${guest.name}, finished `))).toBeVisible();
  await expect(ask.getByText(/last game you share/)).toHaveCount(0);
  await expect(ask.getByRole('button', { name: 'Delete game', exact: true })).toBeEnabled();
  await ask.getByRole('button', { name: 'Delete game', exact: true }).click();
  await expect(host.page.getByRole('status')).toHaveText(/^Deleted: Yatzy table with /, SYNC);
  await lobbyLoaded(host.page);
  await expect(host.page.locator('ol[aria-label="Finished Yatzy tables"]')).toHaveCount(0);
  await guest.page.goto(`/#/game/${id}`);
  await expect(guest.page.getByRole('heading', { name: 'Game not found' })).toBeVisible(SYNC);
  await api('GET', `/games/${id}${NEW}`, { credential: guest.credential, expect: 404 });
});

test('four players with 40-character names at 320px: the confirmation, the card with Resigned seats and the final result all fit', async ({
  openContext,
  api,
}, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const long = (letter: string) => `${letter.repeat(27)}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const host = await friend(api, await openContext('arne'), 'Arne', run, long('W'));
  const guests = [
    await friend(api, await openContext('harald'), 'Harald', run, long('M')),
    await friend(api, await openContext('ingrid'), 'Ingrid', run, long('Q')),
    await friend(api, await openContext('sigrid'), 'Sigrid', run, long('G')),
  ];
  const id = await seat(api, host, guests, 'free');
  const act = (who: Friend, revision: number, action: unknown) =>
    api('POST', `/games/${id}/actions${NEW}`, { credential: who.credential, data: { requestId: crypto.randomUUID(), expectedRevision: revision, action }, expect: 200 });
  await act(guests[2], 0, { type: 'resign' });

  const page = host.page;
  await page.setViewportSize({ width: 320, height: 720 });
  await openTable(page, `/#/game/${id}`);
  await expect(page.getByRole('columnheader').filter({ hasText: 'Resigned' })).toHaveCount(1);
  await fits(page, 'card with a resigned seat');
  await openSection(page, 'Table');
  await resignControl(page).click();
  await expect(confirmation(page)).toContainText(' play on.');
  await fits(page, 'confirmation with two long names');
  const box = (await confirmation(page).getByRole('button', { name: 'Resign', exact: true }).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  await confirmation(page).getByRole('button', { name: 'Keep playing' }).click();

  // Two more leave through the API; the host is the last one and wins.
  await act(guests[0], 1, { type: 'resign' });
  await act(guests[1], 2, { type: 'resign' });
  await expect(page.getByRole('status')).toHaveText('Finished. You win by resignation', POLLED);
  await expect(page.getByRole('list', { name: 'Resigned, without a place:' }).getByRole('listitem')).toHaveCount(3);
  await fits(page, 'result by resignation');
  await openLobby(page);
  await showTab(page, 'Finished');
  await expect(page.getByRole('list', { name: 'Finished Yatzy tables' }).getByRole('link')).toContainText(['Won']);
  await fits(page, 'lobby with the result');
  // A resigned player's lobby and result, with the long winner's name.
  const other = guests[0].page;
  await other.setViewportSize({ width: 320, height: 720 });
  await openLobby(other);
  await showTab(other, 'Finished');
  await expect(other.getByRole('list', { name: 'Finished Yatzy tables' }).getByRole('link')).toContainText(['Resigned']);
  await fits(other, 'a resigned player’s lobby');
});
