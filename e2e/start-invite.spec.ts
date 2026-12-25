// Start a game and Invite a friend as views in place of the lists, and requests that outlive
// their view (#157). Independent browsers against the real backend, on desktop and phone, with
// throwaway players. What a request became is always checked on the server too: one challenge,
// one invitation, never two.
import type { BrowserContext, Page } from '@playwright/test';
import { backToLists, expect, inviteFriend, LOAD_BUDGET, lobbyLoaded, lobbyTab, openLobby, showTab, startGame, test, uniqueName } from './fixtures';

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
  await context.addInitScript((saved) => localStorage.getItem('friendlygames.identity') ?? localStorage.setItem('friendlygames.identity', JSON.stringify(saved)), identity);
  return { name, id: entered.player.id, credential: entered.deviceCredential, page: await context.newPage() };
}

/** The host and each guest become friends through a friend invitation: no game between them. */
async function connect(api: Api, host: Friend, guests: Friend[]) {
  for (const guest of guests) {
    const { invitation } = await api('POST', '/friend-invitations', { credential: host.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
    await api('POST', '/friend-invitations/accept', { credential: guest.credential, data: { token: invitation.token }, expect: 200 });
  }
}

const outgoingOf = async (api: Api, who: Friend) => (await api('GET', `/challenges${NEW}`, { credential: who.credential, expect: 200 })).outgoing as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
const invitationsOf = async (api: Api, who: Friend) => (await api('GET', '/friend-invitations', { credential: who.credential, expect: 200 })).invitations as { id: string }[];
const runId = (project: string) => `${Date.now()}-${project}-${crypto.randomUUID().slice(0, 8)}`;
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
const waiting = (page: Page) => page.locator('ul.challenges[aria-label="Challenges waiting for others"]');
const closeView = (page: Page) => page.getByRole('button', { name: 'Your games', exact: true });
const asked = (page: Page) => page.getByLabel('What you asked for');
const stored = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));

/**
 * Holds the answer to the next matching POST: the server does the work at once, and the page
 * gets its answer (or loses it, with every automatic repeat) only when the test says so.
 */
async function holdAnswers(page: Page, glob: string) {
  let release!: (how: 'deliver' | 'lose') => void;
  const gate = new Promise<'deliver' | 'lose'>((resolve) => (release = resolve));
  let reached!: () => void;
  const done = new Promise<void>((resolve) => (reached = resolve));
  await page.route(glob, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch();
    reached();
    if ((await gate) === 'lose') await route.abort('connectionreset');
    else await route.fulfill({ response });
  });
  return { done, release };
}

async function onboard(page: Page, name: string, email: string) {
  await page.getByLabel('Your email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Create my player' }).click();
}

/** The player goes to another page of the site by a link, as with any navigation; `goBack` brings them back. */
async function leaveForOneDevice(page: Page) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Play on one device' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Playing on one device' })).toBeVisible();
}
async function comeBack(page: Page) {
  await page.goBack();
  await lobbyLoaded(page);
}

test('by keyboard at 320px: Fischer Random with a connected friend, described before it is sent, sent once, and back to the lists', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const LONG = `${'W'.repeat(27)}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`; // 40 characters, the limit
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run, LONG);
  await connect(api, arne, [harald]);
  const page = arne.page;
  await page.setViewportSize({ width: 320, height: 640 });
  await openLobby(page);
  await showTab(page, 'Waiting');
  const address = page.url();

  // The view opens in place of the lists: focus on its heading, nothing in the address.
  const start = page.getByRole('button', { name: 'Start a game', exact: true });
  await start.focus();
  await page.keyboard.press('Enter');
  const heading = page.getByRole('heading', { name: 'Start a game' });
  await expect(heading).toBeFocused();
  await expect(page.getByRole('tablist')).toBeHidden();
  expect(page.url()).toBe(address);
  await fits(page);

  // The way back comes first, then the game, then its variant: each says what it is.
  await page.keyboard.press('Tab');
  await expect(closeView(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'Chess', exact: true })).toBeFocused();
  await expect(page.getByRole('radio', { name: 'Chess', exact: true })).toHaveAccessibleDescription('2 players Standard or Fischer Random.');
  await expect(page.getByRole('radio', { name: 'Yatzy' })).toHaveAccessibleDescription('2 to 4 players Five dice. The server throws them.');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'Standard' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const fischer = page.getByRole('radio', { name: 'Fischer Random (Chess960)' });
  await expect(fischer).toBeChecked();
  await expect(fischer).toHaveAccessibleDescription('Shuffled back row Also called Chess960. Same rules, a new start each game.');
  await expect(page.getByRole('radio', { name: 'Chess', exact: true })).toBeChecked();
  await expect(page.getByText(/one of 960 arrangements/)).toBeVisible();

  // Nobody is chosen for the player; Enter sends nothing until someone is.
  const picker = page.getByRole('group', { name: 'Play with' });
  await expect(picker.getByRole('radio', { name: LONG, exact: true })).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Send challenge' })).toBeDisabled();
  await picker.getByRole('radio', { name: LONG, exact: true }).focus();
  await page.keyboard.press('Space');
  // This journey keeps the form as it opens: Undo before sending is on, and the summary says so (#191).
  await expect(page.getByText(`You play White and ${LONG} plays Black. Moves wait 5 seconds before they are sent, with Undo. The game starts when ${LONG} accepts your challenge.`)).toBeVisible();
  await fits(page);
  await page.keyboard.press('Enter');

  // Sent: said in the view, naming Waiting; focus is not lost with the form.
  await expect(page.getByText(`Challenge sent to ${LONG}.`, { exact: false })).toBeVisible();
  await expect(page.getByText(`Challenge sent to ${LONG}.`, { exact: false })).toContainText('until then you’ll find it under Waiting');
  await expect(heading).toBeFocused();
  await fits(page);
  const sent = await outgoingOf(api, arne);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ type: 'chess960', state: 'pending' });

  // Back to the lists: where the player was, with the challenge in it.
  await page.getByRole('button', { name: 'Back to Your games' }).focus();
  await page.keyboard.press('Enter');
  await expect(start).toBeFocused();
  await expect(lobbyTab(page, 'Waiting')).toHaveAttribute('aria-selected', 'true');
  await expect(lobbyTab(page, 'Waiting')).toHaveAccessibleName(/, 1 game or challenge$/, { timeout: LOAD_BUDGET });
  await expect(waiting(page).getByText(`Your Fischer Random challenge to ${LONG}`)).toBeVisible();
  await fits(page);

  // Escape closes the view as well, and the form opens fresh: no second challenge by accident.
  await page.keyboard.press('Enter');
  await expect(heading).toBeFocused();
  await expect(page.getByRole('radio', { name: 'Chess', exact: true })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Send challenge' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(start).toBeFocused();
  expect(await outgoingOf(api, arne)).toHaveLength(1);
});

test('a challenge whose answer is lost while the player is elsewhere: said on the lists, retried as the same request, one challenge', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  await connect(api, arne, [harald]);
  const page = arne.page;
  await openLobby(page);
  await startGame(page);
  await page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name: harald.name, exact: true }).check();

  // The challenge is made on the server; its answer is on its way and will be lost.
  const answer = await holdAnswers(page, '**/game-api/challenges?*');
  await page.getByRole('button', { name: 'Send challenge' }).click();
  await answer.done;
  // While it is on its way the view cannot be closed and nothing more can be sent…
  await expect(page.getByText('Sending…', { exact: false })).toBeVisible();
  await expect(closeView(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Send challenge' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Start a game' })).toBeVisible();
  // …but the player can always leave the page. The answer is lost while they are away.
  await leaveForOneDevice(page);
  answer.release('lose');
  await comeBack(page);

  // The lists say so, and the challenge that was made is already under Waiting.
  const strip = page.getByRole('alert').filter({ hasText: `Your request to start Chess with ${harald.name} couldn’t be confirmed. It may or may not have been sent.` });
  await expect(strip).toBeVisible({ timeout: LOAD_BUDGET });
  expect(await outgoingOf(api, arne)).toHaveLength(1);
  await showTab(page, 'Waiting');
  await expect(waiting(page).getByText(`Your Chess challenge to ${harald.name}`)).toBeVisible({ timeout: LOAD_BUDGET });
  await expect(strip).toBeVisible(); // whichever view is shown

  // Start a game is that request, as it was asked: nothing else can be started in its place.
  await startGame(page);
  await expect(asked(page)).toContainText('Chess');
  await expect(asked(page)).toContainText(harald.name);
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByText('To start something different, try again or discard this one first.')).toBeVisible();
  await backToLists(page);

  // Trying again finds the challenge that was made: still one.
  await page.unroute('**/game-api/challenges?*');
  await strip.getByRole('button', { name: 'Open it' }).click();
  await expect(page.getByRole('heading', { name: 'Start a game' })).toBeFocused();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(`Challenge sent to ${harald.name}.`, { exact: false })).toBeVisible();
  expect(await outgoingOf(api, arne)).toHaveLength(1);
  await page.getByRole('button', { name: 'Back to Your games' }).click();
  await expect(strip).toHaveCount(0);
  await expect(waiting(page).getByRole('listitem')).toHaveCount(1);
});

test('a Yatzy table for three sent while the player is elsewhere: the turn order is kept, the lists say it was sent, and nobody is moved', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const host = await friend(api, await openContext('arne'), 'Arne', run);
  const anna = await friend(api, await openContext('anna'), 'Anna', run);
  const ben = await friend(api, await openContext('ben'), 'Ben', run);
  await connect(api, host, [anna, ben]);
  const page = host.page;
  await openLobby(page);
  await startGame(page);
  await page.getByRole('radio', { name: 'Yatzy' }).check();
  await page.getByRole('radio', { name: 'Free' }).check();
  // Ben before Anna: the order they are picked in is the order they play in.
  await page.getByRole('checkbox', { name: ben.name, exact: true }).check();
  await page.getByRole('checkbox', { name: anna.name, exact: true }).check();
  await expect(page.getByRole('list', { name: 'Turn order' }).getByRole('listitem')).toHaveText(['You (host)', ben.name, anna.name]);

  const answer = await holdAnswers(page, '**/game-api/challenges?*');
  await page.getByRole('button', { name: 'Send Yatzy challenge' }).click();
  await answer.done;
  await expect(asked(page)).toContainText(`You, ${ben.name} and ${anna.name}`);
  await leaveForOneDevice(page);
  // Coming back while it is still on its way: it is shown as on its way, and cannot be sent again.
  await comeBack(page);
  await expect(page.getByRole('status').filter({ hasText: `Sending: Yatzy (Free) with ${ben.name} and ${anna.name}…` })).toBeVisible();
  await startGame(page);
  await expect(asked(page)).toContainText('Free');
  await expect(closeView(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Send Yatzy challenge' })).toHaveCount(0);
  await leaveForOneDevice(page);
  answer.release('deliver');
  await expect(page.getByRole('heading', { level: 2, name: 'Playing on one device' })).toBeVisible(); // the answer moved nobody
  await comeBack(page);

  const strip = page.getByRole('status').filter({ hasText: `Yatzy (Free) with ${ben.name} and ${anna.name}: your challenge is sent. It is under Waiting.` });
  await expect(strip).toBeVisible({ timeout: LOAD_BUDGET });
  await strip.getByRole('button', { name: 'Open it' }).click();
  await expect(page.getByText(`Challenge sent to ${ben.name} and ${anna.name}.`, { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Back to Your games' }).click();
  await expect(strip).toHaveCount(0);

  const sent = await outgoingOf(api, host);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ type: 'yatzy', mode: 'free' });
  expect(sent[0].seats.map((seat: { player: { id: string } }) => seat.player.id)).toEqual([host.id, ben.id, anna.id]);
});

test('someone new by a link, Chess and Fischer Random: the link is in the view, and under Waiting before and after a reload', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const page = arne.page;
  await openLobby(page);

  const links: string[] = [];
  for (const [name, label] of [['Chess', 'Chess'], ['Fischer Random (Chess960)', 'Fischer Random']] as const) {
    await startGame(page);
    await page.getByRole('radio', { name, exact: true }).check();
    // Nobody to pick yet: the link is the way, and the view says no email is sent.
    await page.getByLabel('Friend’s email').fill(`${label.toLowerCase().replace(' ', '-')}-${run}@example.test`);
    await expect(page.getByText('You’ll get a link to send them yourself. No email is sent. The game starts when they accept.')).toBeVisible();
    await page.getByRole('button', { name: 'Create challenge link' }).click();
    await expect(page.getByText(`Your ${label} challenge is ready.`, { exact: false })).toContainText('Until then you’ll find it, and this link, under Waiting.');
    const link = await page.getByRole('region', { name: 'Start a game' }).getByLabel('Invitation link', { exact: true }).inputValue();
    expect(link).toMatch(/#\/challenge\/[A-Za-z0-9_-]{43}$/);
    links.push(link);
    await page.getByRole('button', { name: 'Back to Your games' }).click();
  }
  expect(new Set(links).size).toBe(2);

  const listed = async () => {
    await showTab(page, 'Waiting');
    await expect(waiting(page).getByRole('listitem')).toHaveCount(2, { timeout: LOAD_BUDGET });
    const shown = await waiting(page).getByLabel('Invitation link', { exact: true }).evaluateAll((fields) => fields.map((field) => (field as HTMLInputElement).value));
    expect(shown.sort()).toEqual([...links].sort());
  };
  await listed();
  await page.reload();
  await lobbyLoaded(page);
  await listed();
  expect(await outgoingOf(api, arne)).toHaveLength(2);
});

test('a friend link that arrives after the player left is kept: across the lists, Start a game and another page, until a reload', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const page = arne.page;
  const card = page.getByRole('region', { name: 'Invite a friend' });
  const linkField = card.getByRole('textbox', { name: 'Invitation link', exact: true });
  await openLobby(page);
  await inviteFriend(page);

  const answer = await holdAnswers(page, '**/game-api/friend-invitations?*');
  await card.getByRole('button', { name: 'Create an invitation link' }).click();
  await answer.done;
  await expect(card.getByRole('button', { name: 'Creating…' })).toBeDisabled();
  await expect(closeView(page)).toBeDisabled();
  await leaveForOneDevice(page);
  answer.release('deliver');
  await comeBack(page);

  // The link can never be asked for again, so it was kept for them.
  const strip = page.getByRole('status').filter({ hasText: 'Your new friend invitation link is ready.' });
  await expect(strip).toBeVisible({ timeout: LOAD_BUDGET });
  await strip.getByRole('button', { name: 'Open it' }).click();
  await expect(linkField).toBeVisible();
  const link = await linkField.inputValue();
  expect(link).toMatch(/#\/friend\/[A-Za-z0-9_-]{43}$/);
  await expect(card.getByText(/It stays here until you choose Done or reload the page, also if you close this view/)).toBeVisible();
  await expect(card.getByRole('list', { name: 'Waiting to be accepted (1 of 20)' }).getByRole('listitem')).toContainText('Its link is shown above');
  expect(await invitationsOf(api, arne)).toHaveLength(1);

  // Closing, switching to Start a game, another page and back: the same link, and no reminder now that it was seen.
  await backToLists(page);
  await expect(strip).toHaveCount(0);
  await startGame(page);
  await leaveForOneDevice(page);
  await comeBack(page);
  await inviteFriend(page);
  await expect(linkField).toHaveValue(link);
  // It lives in the page's memory only: nothing of it is written to this browser.
  expect(await stored(page)).not.toContain(link.split('/friend/')[1]);

  // A reload forgets it, as before; the invitation is still there and its link can be replaced.
  await page.reload();
  await lobbyLoaded(page);
  await inviteFriend(page);
  await expect(card.getByRole('list', { name: 'Waiting to be accepted (1 of 20)' }).getByRole('listitem')).toHaveCount(1);
  await expect(linkField).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Replace the link of Invitation 1,/ })).toBeVisible();
  expect(await invitationsOf(api, arne)).toHaveLength(1);
});

test('another player enters in the same browser: nothing of the first player’s unanswered request is shown or sent', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  await connect(api, arne, [harald]);
  const page = arne.page;
  await openLobby(page);
  await startGame(page);
  await page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name: harald.name, exact: true }).check();
  const answer = await holdAnswers(page, '**/game-api/challenges?*');
  await page.getByRole('button', { name: 'Send challenge' }).click();
  await answer.done;
  answer.release('lose');
  await expect(page.getByText(/Couldn’t confirm whether the game was created/)).toBeVisible({ timeout: LOAD_BUDGET });
  await page.unroute('**/game-api/challenges?*');
  await backToLists(page);
  await expect(page.getByRole('alert').filter({ hasText: 'couldn’t be confirmed' })).toBeVisible();

  // The server stops knowing this browser (as after signing out elsewhere), and someone else enters.
  await page.route('**/game-api/games?*', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'unauthenticated', message: 'Unknown device.' } }) })
      : route.fallback(),
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'We don’t recognise this browser any more' })).toBeVisible({ timeout: LOAD_BUDGET });
  await page.unroute('**/game-api/games?*');
  await page.getByRole('button', { name: 'Enter my email' }).click();
  const BERIT = uniqueName('Berit');
  await onboard(page, BERIT, `berit-${run}@example.test`);
  await lobbyLoaded(page);
  await expect(page.getByRole('button', { name: `Your details, ${BERIT}` })).toBeVisible();

  // Berit sees nothing of it, on the lists or in Start a game, and can start her own.
  await expect(page.getByRole('alert').filter({ hasText: 'couldn’t be confirmed' })).toHaveCount(0);
  await expect(page.getByText(harald.name)).toHaveCount(0);
  await startGame(page);
  await expect(asked(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  await expect(page.getByLabel('Friend’s email')).toBeVisible();
  // Arne's challenge is his alone, made once.
  expect(await outgoingOf(api, arne)).toHaveLength(1);
});
