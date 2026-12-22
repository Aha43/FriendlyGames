// Start a game by family and variant (#163): Chess → Standard / Fischer Random, Yatzy → Forced /
// Free. Independent browsers against the real backend, desktop and phone, throwaway players.
// What reaches the server is always checked there: the stored type and mode, each request once.
import type { BrowserContext, Page } from '@playwright/test';
import { backToLists, expect, LOAD_BUDGET, lobbyLoaded, lobbyTab, openLobby, showTab, startGame, test, uniqueName } from './fixtures';

const NEW = '?types=chess,chess960,yatzy&contract=2';
type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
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
async function connect(api: Api, host: Friend, guests: Friend[]) {
  for (const guest of guests) {
    const { invitation } = await api('POST', '/friend-invitations', { credential: host.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
    await api('POST', '/friend-invitations/accept', { credential: guest.credential, data: { token: invitation.token }, expect: 200 });
  }
}
/** What the server holds: the stored type, the mode for a table, and who is seated in which order. */
const sentBy = async (api: Api, who: Friend) =>
  ((await api('GET', `/challenges${NEW}`, { credential: who.credential, expect: 200 })).outgoing as any[]) // eslint-disable-line @typescript-eslint/no-explicit-any
    .map((c) => `${c.type}${c.mode ? ':' + c.mode : ''} ${c.seats.map((seat: { player: { id: string } }) => seat.player.id).join(',')}`)
    .sort();
const runId = (project: string) => `${Date.now()}-${project}-${crypto.randomUUID().slice(0, 8)}`;
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
const asked = (page: Page) => page.getByLabel('What you asked for');
const radio = (page: Page, name: string) => page.getByRole('radio', { name, exact: true });
const names = (page: Page, group: string) => page.getByRole('group', { name: group, exact: true }).getByRole('radio').evaluateAll((radios) => radios.map((r) => r.getAttribute('aria-label')));

/** The next challenge is made on the server, but its answer (and every automatic repeat) is lost. */
async function loseAnswers(page: Page) {
  await page.route('**/game-api/challenges?*', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fetch();
    await route.abort('connectionreset');
  });
}
async function discard(page: Page) {
  await page.getByRole('button', { name: 'Discard…' }).click();
  await expect(page.getByText(/It may still have been sent/)).toBeFocused();
  await page.getByRole('button', { name: 'Discard it' }).click();
}

test('every choice there is, by keyboard at 320px: the game first, then its variant or order; each is sent as its stored type', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const LONG = `${'W'.repeat(27)}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`; // 40 characters, the limit
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run, LONG);
  const ingrid = await friend(api, await openContext('ingrid'), 'Ingrid', run);
  await connect(api, arne, [harald, ingrid]);
  const page = arne.page;
  await page.setViewportSize({ width: 320, height: 640 });
  await openLobby(page);
  await startGame(page);

  // Three games and nothing that cannot be played; Chess and Standard are where it starts, as before.
  // (Word duel's own choice, its language, is followed through in word-duel.spec.ts.)
  expect(await names(page, 'Game')).toEqual(['Chess', 'Yatzy', 'Word duel']);
  expect(await names(page, 'Variant')).toEqual(['Standard', 'Fischer Random (Chess960)']);
  await expect(radio(page, 'Chess')).toBeChecked();
  await expect(radio(page, 'Standard')).toBeChecked();
  await expect(radio(page, 'Chess')).toHaveAccessibleDescription('2 players Standard or Fischer Random.');
  await expect(radio(page, 'Standard')).toHaveAccessibleDescription('The usual start Classic chess.');
  await expect(page.getByRole('group', { name: 'Order', exact: true })).toHaveCount(0);
  await expect(page.getByText(/Maxi/)).toHaveCount(0);
  await fits(page);
  // Nobody is picked for the player in either family.
  await expect(page.getByRole('group', { name: 'Play with' }).getByRole('radio', { checked: true })).toHaveCount(0);

  const pick = async (name: string) => {
    await page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name, exact: true }).focus();
    await page.keyboard.press('Space');
  };
  const sendAndAnother = async () => {
    await page.keyboard.press('Enter');
    await expect(page.getByText('Challenge sent to', { exact: false })).toBeVisible();
    await fits(page);
    await page.getByRole('button', { name: 'Start another' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('group', { name: 'Game', exact: true })).toBeVisible();
  };

  // Chess → Standard.
  await pick(LONG);
  await expect(page.getByText(`You play White and ${LONG} plays Black.`, { exact: false })).toBeVisible();
  await fits(page);
  await sendAndAnother();

  // Chess → Fischer Random: arrows move within the variant and leave the game alone.
  await radio(page, 'Standard').focus();
  await page.keyboard.press('ArrowRight');
  await expect(radio(page, 'Fischer Random (Chess960)')).toBeChecked();
  await expect(radio(page, 'Chess')).toBeChecked();
  await expect(radio(page, 'Fischer Random (Chess960)')).toHaveAccessibleDescription('Shuffled back row Also called Chess960. Same rules, a new start each game.');
  await expect(page.getByText(/one of 960 arrangements/)).toBeVisible();
  await pick(ingrid.name);
  await fits(page);
  await sendAndAnother();

  // Yatzy → Forced, then Free: an order instead of a variant, seats instead of one opponent.
  for (const order of ['Forced', 'Free'] as const) {
    await radio(page, 'Chess').focus();
    await page.keyboard.press('ArrowRight');
    await expect(radio(page, 'Yatzy')).toBeChecked();
    await expect(radio(page, 'Yatzy')).toHaveAccessibleDescription('2 to 4 players Five dice. The server throws them.');
    expect(await names(page, 'Order')).toEqual(['Forced', 'Free']);
    await expect(page.getByRole('group', { name: 'Variant', exact: true })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Play with' })).toHaveCount(0);
    await expect(radio(page, 'Forced')).toHaveAccessibleDescription('Top to bottom Fill the card one row after another.');
    await expect(radio(page, 'Free')).toHaveAccessibleDescription('Any empty row Score any empty row you like.');
    await radio(page, 'Forced').focus();
    if (order === 'Free') await page.keyboard.press('ArrowRight');
    await expect(radio(page, order)).toBeChecked();
    // Ingrid before the long name: picked order is playing order.
    for (const guest of [ingrid.name, LONG]) {
      await page.getByRole('checkbox', { name: guest, exact: true }).focus();
      await page.keyboard.press('Space');
    }
    await expect(page.getByRole('list', { name: 'Turn order' }).getByRole('listitem')).toHaveText(['You (host)', ingrid.name, LONG]);
    await fits(page);
    await sendAndAnother();
  }

  expect(await sentBy(api, arne)).toEqual(
    [
      `chess ${arne.id},${harald.id}`,
      `chess960 ${arne.id},${ingrid.id}`,
      `yatzy:forced ${arne.id},${ingrid.id},${harald.id}`,
      `yatzy:free ${arne.id},${ingrid.id},${harald.id}`,
    ].sort(),
  );
  // All four are under Waiting.
  await backToLists(page);
  await showTab(page, 'Waiting');
  await expect(lobbyTab(page, 'Waiting')).toHaveAccessibleName(/, 4 games and challenges$/, { timeout: LOAD_BUDGET });
  await fits(page);
});

test('a lost answer and the catalogue: the request stays what it was; another family or variant is sent only after discarding, as its own request', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  const ingrid = await friend(api, await openContext('ingrid'), 'Ingrid', run);
  await connect(api, arne, [harald, ingrid]);
  const page = arne.page;
  await openLobby(page);
  await startGame(page);

  // Looking around the catalogue before sending keeps each family as it was left.
  await radio(page, 'Fischer Random (Chess960)').check();
  await page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name: harald.name, exact: true }).check();
  await radio(page, 'Yatzy').check();
  await radio(page, 'Free').check();
  await page.getByRole('checkbox', { name: ingrid.name, exact: true }).check();
  await page.getByRole('checkbox', { name: harald.name, exact: true }).check();
  await radio(page, 'Chess').check();
  await expect(radio(page, 'Fischer Random (Chess960)')).toBeChecked();
  await expect(page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name: harald.name, exact: true })).toBeChecked();
  expect(await sentBy(api, arne)).toEqual([]); // looking is not sending

  // Fischer Random with Harald is made on the server; its answer is lost.
  await loseAnswers(page);
  await page.getByRole('button', { name: 'Send challenge' }).click();
  await expect(page.getByText(/Couldn’t confirm whether the game was created/)).toBeVisible({ timeout: LOAD_BUDGET });
  const one = [`chess960 ${arne.id},${harald.id}`];
  expect(await sentBy(api, arne)).toEqual(one);

  // The view is that request: no game or variant to change it into, here or after leaving and coming back.
  await expect(asked(page)).toContainText('Chess');
  await expect(asked(page)).toContainText('Fischer Random');
  await expect(asked(page)).toContainText(harald.name);
  await expect(page.getByRole('radio')).toHaveCount(0);
  await backToLists(page);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Play on one device' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Playing on one device' })).toBeVisible();
  await page.goBack();
  await lobbyLoaded(page);
  await startGame(page);
  await expect(asked(page)).toContainText('Fischer Random');
  await expect(page.getByRole('radio')).toHaveCount(0);
  // Trying again is the same request: still the one challenge.
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(/Couldn’t confirm whether the game was created/)).toBeVisible({ timeout: LOAD_BUDGET });
  expect(await sentBy(api, arne)).toEqual(one);

  // Discarded, the form is back on that family, variant and friend. What was only looked at in
  // the other family was never asked for, and went with the view when it was closed.
  await discard(page);
  await expect(radio(page, 'Chess')).toBeChecked();
  await expect(radio(page, 'Fischer Random (Chess960)')).toBeChecked();
  await expect(page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name: harald.name, exact: true })).toBeChecked();
  await radio(page, 'Yatzy').check();
  await expect(radio(page, 'Forced')).toBeChecked();
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await radio(page, 'Free').check();
  await page.getByRole('checkbox', { name: ingrid.name, exact: true }).check();
  await page.getByRole('checkbox', { name: harald.name, exact: true }).check();
  await expect(page.getByRole('list', { name: 'Turn order' }).getByRole('listitem')).toHaveText(['You (host)', ingrid.name, harald.name]);

  // The other family is its own request; its answer is lost as well, and retried into one table challenge.
  await page.getByRole('button', { name: 'Send Yatzy challenge' }).click();
  await expect(page.getByText(/Couldn’t confirm whether the table was created/)).toBeVisible({ timeout: LOAD_BUDGET });
  const two = [...one, `yatzy:free ${arne.id},${ingrid.id},${harald.id}`].sort();
  expect(await sentBy(api, arne)).toEqual(two);
  await expect(asked(page)).toContainText('Yatzy');
  await expect(asked(page)).toContainText('Free');
  await expect(asked(page)).toContainText(`You, ${ingrid.name} and ${harald.name}`);
  await page.unroute('**/game-api/challenges?*');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(`Challenge sent to ${ingrid.name} and ${harald.name}.`, { exact: false })).toBeVisible();
  expect(await sentBy(api, arne)).toEqual(two);

  // The other order of the same table, and the other variant with the same friend, are new requests too.
  await page.getByRole('button', { name: 'Start another' }).click();
  await radio(page, 'Yatzy').check();
  await radio(page, 'Forced').check();
  await page.getByRole('checkbox', { name: ingrid.name, exact: true }).check();
  await page.getByRole('checkbox', { name: harald.name, exact: true }).check();
  await page.getByRole('button', { name: 'Send Yatzy challenge' }).click();
  await expect(page.getByText('Challenge sent to', { exact: false })).toBeVisible();
  // Start another keeps the game that was just chosen; the people are picked anew.
  await page.getByRole('button', { name: 'Start another' }).click();
  await expect(radio(page, 'Yatzy')).toBeChecked();
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await radio(page, 'Chess').check();
  await radio(page, 'Standard').check();
  await page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name: harald.name, exact: true }).check();
  await page.getByRole('button', { name: 'Send challenge' }).click();
  await expect(page.getByText(`Challenge sent to ${harald.name}.`, { exact: false })).toBeVisible();
  expect(await sentBy(api, arne)).toEqual([...two, `yatzy:forced ${arne.id},${ingrid.id},${harald.id}`, `chess ${arne.id},${harald.id}`].sort());
});
