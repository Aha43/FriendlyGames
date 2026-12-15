// Challenges (#134): everyone accepts before a game starts. Independent browsers against the
// real backend, on desktop and phone. Players are made through the API; everything a player
// does about a challenge is done in the page.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, LOAD_BUDGET, lobbyLoaded, lobbyTab, ongoingGame, ongoingGames, openLobby, openTable, showTab, test, uniqueName, startGame, openSection } from './fixtures';

const SYNC = { timeout: LOAD_BUDGET };
// Setup calls speak as a site from before challenges (no contract level): legacy starts.
const OLD = '?types=chess,chess960,yatzy';
const NEW = `${OLD}&contract=2`;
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

/** The host and each guest become friends through a friend invitation: no game between them. */
async function connect(api: Api, host: Friend, guests: Friend[]) {
  for (const guest of guests) {
    const { invitation } = await api('POST', '/friend-invitations', { credential: host.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
    await api('POST', '/friend-invitations/accept', { credential: guest.credential, data: { token: invitation.token }, expect: 200 });
  }
}

const challengesOf = async (api: Api, who: Friend) => api('GET', `/challenges${NEW}`, { credential: who.credential, expect: 200 });
const gamesOf = async (api: Api, who: Friend) => (await api('GET', `/games${NEW}`, { credential: who.credential, expect: 200 })).games as { id: string; type: string; status: string }[];
// The two challenge lists are in different views of Your games (#156): to answer under Needs you,
// waiting for others under Waiting. Found whether shown or not, so "it is gone" means gone from
// the page; to see or use one, show its view first.
const forMe = (page: Page) => page.locator('ul.challenges[aria-label="Challenges to answer"]');
const waiting = (page: Page) => page.locator('ul.challenges[aria-label="Challenges waiting for others"]');
const news = (page: Page) => page.getByRole('list', { name: 'News about your challenges' });
// Emails must differ between tests that start in the same millisecond on other workers.
const runId = (project: string) => `${Date.now()}-${project}-${crypto.randomUUID().slice(0, 8)}`;
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

/** The next matching POST reaches the server, but its answer (and every automatic repeat's) is lost. */
async function loseAnswers(page: Page, glob: string) {
  await page.route(glob, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch();
    await route.abort('connectionreset');
  });
}

test('chess by name: nothing starts until the friend accepts; refresh keeps it; a lost answer is retried into one game', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  await connect(api, arne, [harald]);

  // Arne challenges Harald by name. The page says Harald has to accept, and opens no table.
  await openLobby(arne.page);
  await startGame(arne.page);
  await arne.page.getByRole('group', { name: 'Play with' }).getByRole('radio', { name: harald.name, exact: true }).check();
  await expect(arne.page.getByText(`The game starts when ${harald.name} accepts your challenge.`)).toBeVisible();
  // The challenge is made, but its answer is lost: trying again finds that one challenge.
  await loseAnswers(arne.page, '**/game-api/challenges?*');
  await arne.page.getByRole('button', { name: 'Send challenge' }).click();
  await expect(arne.page.getByText(/Couldn’t confirm/)).toBeVisible(SYNC);
  await arne.page.unroute('**/game-api/challenges?*');
  await arne.page.getByRole('button', { name: 'Try again' }).click();
  await expect(arne.page.getByText(`Challenge sent to ${harald.name}.`, { exact: false })).toBeVisible();
  expect((await challengesOf(api, arne)).outgoing).toHaveLength(1);
  expect(await gamesOf(api, arne)).toHaveLength(0);
  expect(arne.page.url()).not.toContain('/game/');

  // After a refresh it is still there, as a challenge and not as a game.
  await arne.page.reload();
  await lobbyLoaded(arne.page);
  // It waits for Harald, so it is under Waiting and counted there, and nothing needs Arne.
  await expect(lobbyTab(arne.page, 'Waiting')).toHaveAccessibleName(/, 1 game or challenge$/);
  await expect(lobbyTab(arne.page, 'Needs you')).toHaveAccessibleName(/, 0 games and challenges$/);
  await expect(waiting(arne.page).getByText(`Your Chess challenge to ${harald.name}`)).toBeHidden();
  await showTab(arne.page, 'Waiting');
  await expect(waiting(arne.page).getByText(`Your Chess challenge to ${harald.name}`)).toBeVisible();
  await expect(waiting(arne.page).getByText(`Waiting for: ${harald.name}.`, { exact: false })).toBeVisible();
  await expect(ongoingGames(arne.page)).toHaveCount(0);

  // Harald finds it apart from his games; looking at it, and refreshing, accepts nothing.
  await openLobby(harald.page);
  await expect(forMe(harald.page).getByText(`${arne.name} challenges you to Chess`)).toBeVisible();
  await expect(forMe(harald.page).getByText(`You play Black. ${arne.name} plays White.`)).toBeVisible();
  await harald.page.reload();
  await expect(forMe(harald.page).getByRole('button', { name: 'Accept' })).toBeVisible();
  expect((await challengesOf(api, harald)).incoming[0].yourResponse).toBe('pending');

  // He accepts with the keyboard; the answer is lost; Try again opens the one game.
  await loseAnswers(harald.page, '**/game-api/challenges/*/accept?*');
  await forMe(harald.page).getByRole('button', { name: 'Accept' }).focus();
  await harald.page.keyboard.press('Enter');
  await expect(forMe(harald.page).getByRole('alert')).toContainText('Couldn’t confirm that you accepted', SYNC);
  await harald.page.unroute('**/game-api/challenges/*/accept?*');
  await forMe(harald.page).getByRole('button', { name: 'Try again' }).focus();
  await harald.page.keyboard.press('Enter');
  await openTable(harald.page);
  await expect(harald.page.getByRole('region', { name: `Chess: you vs ${arne.name}` })).toBeVisible();
  const games = await gamesOf(api, arne);
  expect(games).toHaveLength(1);
  expect(harald.page.url()).toContain(`/game/${games[0].id}`);

  // Arne's lobby catches up by itself (polling), and the game is playable there.
  // It is his move, so it arrives under Needs you; he is still looking at Waiting and is not moved.
  await expect(ongoingGames(arne.page)).toHaveCount(1, { timeout: 30_000 });
  await expect(waiting(arne.page)).toHaveCount(0);
  await expect(lobbyTab(arne.page, 'Waiting')).toHaveAttribute('aria-selected', 'true');
  await expect(lobbyTab(arne.page, 'Needs you')).toHaveAccessibleName(/, 1 game or challenge$/);
  await expect(ongoingGames(arne.page)).toBeHidden();
  await showTab(arne.page, 'Needs you');
  await ongoingGames(arne.page).click();
  await openTable(arne.page);
  await expect(arne.page.getByRole('status')).toHaveText('Your move');
});

test('Fischer Random by link: a new visitor sees who invites, signs up without accepting, and declines with a reason the host keeps until dismissed', async ({
  openContext,
  api,
}, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const LONG = `${'W'.repeat(27)}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`; // 40 characters, the limit
  const arne = await friend(api, await openContext('arne'), 'Arne', run, LONG);
  const visitor = await (await openContext('visitor')).newPage();

  await openLobby(arne.page);
  await startGame(arne.page);
  await arne.page.getByRole('radio', { name: 'Fischer Random (Chess960)' }).check();
  await arne.page.getByLabel('Friend’s email').fill(`guest-${run}@example.test`);
  await expect(arne.page.getByText('The game starts when they accept.', { exact: false })).toBeVisible();
  await arne.page.getByRole('button', { name: 'Create challenge link' }).click();
  // (The same link is also listed under Waiting once the lobby has refreshed.)
  const link = await arne.page.getByRole('region', { name: 'Start a game' }).getByLabel('Invitation link', { exact: true }).inputValue();
  expect(link).toMatch(/#\/challenge\/[A-Za-z0-9_-]{43}$/);

  // The host sees it waiting, with the address only they see, and the link again on this device.
  await arne.page.reload();
  await lobbyLoaded(arne.page);
  await showTab(arne.page, 'Waiting');
  await expect(waiting(arne.page).getByText('Your Fischer Random challenge to a friend, by link')).toBeVisible();
  await expect(waiting(arne.page).getByText(`guest-${run}@example.test`)).toBeVisible();
  await expect(waiting(arne.page).getByLabel('Invitation link', { exact: true })).toHaveValue(link);

  // A new visitor at 320px: who invites and to what, before any email is asked for.
  await visitor.setViewportSize({ width: 320, height: 800 });
  await visitor.goto(link);
  await expect(visitor.getByRole('heading', { name: `${LONG} challenges you to Fischer Random` })).toBeVisible(SYNC);
  await fits(visitor, 320);
  const GUEST = uniqueName('Guest');
  await visitor.getByLabel('Your email').fill(`guest-${run}@example.test`);
  await visitor.getByRole('button', { name: 'Continue' }).click();
  await visitor.getByLabel('Your name').fill(GUEST);
  await visitor.getByRole('button', { name: 'Create my player' }).click();
  // Signed up, and still nothing accepted: the page waits for an explicit answer.
  await expect(visitor.getByText(`You’re answering as ${GUEST}.`)).toBeVisible(SYNC);
  expect((await challengesOf(api, arne)).outgoing[0].awaiting).toBe(1);
  expect(await gamesOf(api, arne)).toHaveLength(0);

  // Declining, by keyboard, with the longest reason allowed.
  const REASON = `${'Not this week, so busy. '.repeat(9).slice(0, 199)}!`; // 200 characters, the limit
  await visitor.getByRole('button', { name: 'Decline…' }).focus();
  await visitor.keyboard.press('Enter');
  await visitor.getByRole('radio', { name: 'Write a short reason' }).check();
  await visitor.getByLabel(/Your reason, as plain text/).fill(`${REASON} and more that does not fit`);
  await expect(visitor.getByLabel(/Your reason, as plain text/)).toHaveValue(REASON);
  await fits(visitor, 320);
  await visitor.getByRole('button', { name: 'Decline', exact: true }).focus();
  await visitor.keyboard.press('Enter');
  await expect(visitor.getByRole('heading', { name: `You declined ${LONG}’s challenge` })).toBeVisible(SYNC);
  await fits(visitor, 320);
  // The link is spent: opening it again offers nothing to accept.
  await visitor.reload();
  await expect(visitor.getByRole('button', { name: 'Accept' })).toHaveCount(0);
  await expect(visitor.getByRole('heading', { name: `You declined ${LONG}’s challenge` })).toBeVisible(SYNC);

  // The host is told who and why, at 320px too; a refresh keeps it; Dismiss removes it for good.
  await arne.page.setViewportSize({ width: 320, height: 800 });
  await arne.page.reload();
  // One line says who and what; the reason opens on request (#156).
  await expect(news(arne.page).getByRole('listitem')).toContainText(`${GUEST} declined the Fischer Random challenge: “${REASON}”`, SYNC);
  await expect(news(arne.page).getByText(`“${REASON}”`, { exact: false })).toBeHidden();
  await news(arne.page).locator('summary').click();
  await expect(news(arne.page).getByText(`“${REASON}”`, { exact: false })).toBeVisible();
  await expect(waiting(arne.page)).toHaveCount(0);
  await fits(arne.page, 320);
  await arne.page.reload();
  await expect(news(arne.page).getByRole('listitem')).toHaveCount(1, SYNC);
  await news(arne.page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(news(arne.page)).toHaveCount(0);
  await arne.page.reload();
  await lobbyLoaded(arne.page);
  await expect(news(arne.page)).toHaveCount(0);
  expect(await gamesOf(api, arne)).toHaveLength(0);
});

test('Yatzy for four: one declines after another accepted and it is cancelled for everyone; then all accept and the table opens', async ({
  openContext,
  api,
}, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const host = await friend(api, await openContext('host'), 'Arne', run);
  const ingrid = await friend(api, await openContext('ingrid'), 'Ingrid', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  const sigrid = await friend(api, await openContext('sigrid'), 'Sigrid', run);
  const guests = [ingrid, harald, sigrid];
  await connect(api, host, guests);

  const send = async () => {
    await openLobby(host.page);
    await startGame(host.page);
    await host.page.getByRole('radio', { name: 'Yatzy' }).check();
    await expect(host.page.getByText('Everyone you seat has to accept before the table starts.', { exact: false })).toBeVisible();
    for (const guest of guests) await host.page.getByRole('checkbox', { name: guest.name, exact: true }).check();
    await host.page.getByRole('button', { name: 'Send Yatzy challenge' }).click();
    await expect(host.page.getByText('The table starts when everyone has accepted', { exact: false })).toBeVisible();
  };
  await send();
  expect(await gamesOf(api, host)).toHaveLength(0);

  // Ingrid sees the mode, the turn order and who is ready, and accepts: still no table.
  await openLobby(ingrid.page);
  await expect(forMe(ingrid.page).getByText(`${host.name} challenges you to Yatzy (Forced)`)).toBeVisible();
  await expect(forMe(ingrid.page).getByText(`4 players. Turn order: ${host.name}, you, ${harald.name}, ${sigrid.name}.`)).toBeVisible();
  await forMe(ingrid.page).getByRole('button', { name: 'Accept' }).click();
  // Having accepted, it waits for the others: it moves to Waiting, and she stays where she was.
  await expect(forMe(ingrid.page)).toHaveCount(0);
  await expect(lobbyTab(ingrid.page, 'Needs you')).toHaveAttribute('aria-selected', 'true');
  await showTab(ingrid.page, 'Waiting');
  await expect(waiting(ingrid.page).getByText('You accepted.', { exact: false })).toBeVisible();
  expect(ingrid.page.url()).not.toContain('/game/');

  // Harald is told that declining ends it for everyone, and declines with a preset.
  await openLobby(harald.page);
  await expect(forMe(harald.page).getByText(`Accepted: ${ingrid.name}. Waiting for: you and ${sigrid.name}.`, { exact: false })).toBeVisible();
  await forMe(harald.page).getByRole('button', { name: 'Decline…' }).click();
  await expect(forMe(harald.page).getByText('Declining cancels this challenge for everyone invited.', { exact: false })).toBeVisible();
  await forMe(harald.page).getByRole('radio', { name: 'I don’t know this game' }).check();
  await forMe(harald.page).getByRole('button', { name: 'Decline', exact: true }).click();
  await expect(forMe(harald.page)).toHaveCount(0);

  // The host and Ingrid, who had accepted, are told; Sigrid, who had not answered, just no longer has it.
  for (const told of [host, ingrid]) {
    await told.page.reload();
    await expect(news(told.page).getByRole('listitem')).toContainText(`${harald.name} declined the Yatzy (Forced) challenge: “I don’t know this game”`, SYNC);
    await expect(waiting(told.page)).toHaveCount(0);
  }
  await openLobby(sigrid.page);
  await expect(forMe(sigrid.page)).toHaveCount(0);
  await expect(news(sigrid.page)).toHaveCount(0);
  for (const anyone of [host, ...guests]) expect(await gamesOf(api, anyone)).toHaveLength(0);
  // Ingrid cannot bring it back: there is nothing left to accept.
  expect((await challengesOf(api, ingrid)).outgoing).toHaveLength(0);

  // A new challenge, and this time everyone accepts. An accepted guest may still decline until then.
  await send();
  for (const guest of [ingrid, harald]) {
    await guest.page.reload();
    await forMe(guest.page).getByRole('button', { name: 'Accept' }).click();
    await showTab(guest.page, 'Waiting');
    await expect(waiting(guest.page).getByRole('button', { name: 'Decline after all…' })).toBeVisible();
  }
  expect(await gamesOf(api, host)).toHaveLength(0);
  await sigrid.page.reload();
  await forMe(sigrid.page).getByRole('button', { name: 'Accept' }).click();
  // The last acceptance opens the table for Sigrid; the others find it among their games.
  await openTable(sigrid.page);
  const [table] = await gamesOf(api, host);
  expect(table.type).toBe('yatzy');
  expect(sigrid.page.url()).toContain(`/game/${table.id}`);
  for (const other of [host, ingrid, harald]) {
    await other.page.reload();
    await expect(ongoingGame(other.page, table.id)).toHaveCount(1, SYNC);
    await expect(waiting(other.page)).toHaveCount(0);
    expect(await gamesOf(api, other)).toHaveLength(1);
  }
});

test('the host cancels after a guest accepted: the guest is told, and nobody can accept it any more', async ({ openContext, api }, testInfo) => {
  const run = runId(testInfo.project.name);
  const host = await friend(api, await openContext('host'), 'Arne', run);
  const ingrid = await friend(api, await openContext('ingrid'), 'Ingrid', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  await connect(api, host, [ingrid, harald]);
  const { challenge } = await api('POST', `/challenges${NEW}`, {
    credential: host.credential,
    data: { requestId: crypto.randomUUID(), type: 'yatzy', mode: 'free', friendPlayerIds: [ingrid.id, harald.id] },
    expect: 201,
  });
  await api('POST', `/challenges/${challenge.id}/accept${NEW}`, { credential: ingrid.credential, expect: 200 });

  // Harald has it open while the host cancels.
  await openLobby(harald.page);
  await expect(forMe(harald.page).getByRole('button', { name: 'Accept' })).toBeVisible();
  await openLobby(host.page);
  await showTab(host.page, 'Waiting');
  await expect(waiting(host.page).getByText(`Accepted: ${ingrid.name}. Waiting for: ${harald.name}.`, { exact: false })).toBeVisible();
  await waiting(host.page).getByRole('button', { name: 'Cancel challenge…' }).click();
  const confirm = host.page.getByRole('group', { name: 'Confirm cancelling the challenge' });
  await expect(confirm).toContainText('those who accepted are told');
  await confirm.getByRole('button', { name: 'Keep it' }).click();
  await expect(waiting(host.page).getByText('Your Yatzy (Free) challenge', { exact: false })).toBeVisible();
  await waiting(host.page).getByRole('button', { name: 'Cancel challenge…' }).click();
  await confirm.getByRole('button', { name: 'Cancel challenge' }).click();
  await expect(waiting(host.page)).toHaveCount(0);

  // Harald's stale Accept starts nothing and the invitation goes away.
  await forMe(harald.page).getByRole('button', { name: 'Accept' }).click();
  await expect(forMe(harald.page)).toHaveCount(0);
  expect(harald.page.url()).not.toContain('/game/');
  // Ingrid had accepted, so she is told; Harald had not, so he is not.
  await openLobby(ingrid.page);
  await expect(news(ingrid.page).getByRole('listitem')).toContainText(`${host.name} cancelled the Yatzy (Free) challenge. No game was started.`);
  await expect(news(harald.page)).toHaveCount(0);
  for (const anyone of [host, ingrid, harald]) expect(await gamesOf(api, anyone)).toHaveLength(0);
});

test('rematch: asked for on the finished game, accepted there by the other player, with colours swapped', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  // A game from before challenges, played to the end.
  const made = await api('POST', `/games${OLD}`, { credential: arne.credential, data: { friendEmail: `harald-${run}@example.test`, type: 'chess' }, expect: 201 });
  const { game } = await api('POST', `/invitations/redeem${OLD}`, { credential: harald.credential, data: { token: made.invitation.token }, expect: 200 });
  await api('POST', `/games/${game.id}/actions${OLD}`, {
    credential: harald.credential,
    data: { requestId: crypto.randomUUID(), expectedRevision: game.revision, action: { type: 'resign' } },
    expect: 200,
  });

  await openTable(arne.page, `/#/game/${game.id}`);
  await expect(arne.page.getByText(`${harald.name} has to accept before the rematch starts.`)).toBeVisible();
  await arne.page.getByRole('button', { name: 'Play again (you take Black)' }).click();
  const asked = arne.page.getByRole('list', { name: 'Rematch' });
  await expect(asked.getByText(`Your Chess challenge to ${harald.name}`)).toBeVisible();
  await expect(asked.getByText(`You play Black. ${harald.name} plays White.`)).toBeVisible();
  expect((await gamesOf(api, arne)).filter((g) => g.status !== 'finished')).toHaveLength(0);

  // Harald finds it both in his lobby and on the finished game, and accepts there.
  await openLobby(harald.page);
  await expect(forMe(harald.page).getByText(`${arne.name} challenges you to Chess`)).toBeVisible();
  await openTable(harald.page, `/#/game/${game.id}`);
  const offered = harald.page.getByRole('list', { name: 'Rematch' });
  await expect(offered.getByText(`You play White. ${arne.name} plays Black.`)).toBeVisible();
  await expect(harald.page.getByRole('button', { name: /Play again/ })).toHaveCount(0);
  await offered.getByRole('button', { name: 'Accept' }).click();
  await expect(harald.page.getByRole('region', { name: `Chess: you vs ${arne.name}` })).toBeVisible();
  await expect(harald.page.getByRole('status')).toHaveText('Your move', SYNC);
  expect(harald.page.url()).not.toContain(game.id);

  // Arne's finished game learns of it by itself and leads to the rematch.
  await expect(arne.page.getByRole('link', { name: 'Go to the rematch' })).toBeVisible({ timeout: 30_000 });
  expect((await gamesOf(api, arne)).filter((g) => g.status !== 'finished')).toHaveLength(1);
});

test('games from before challenges: an old link still joins at once, and a waiting game nobody joined can be cancelled by its creator', async ({
  openContext,
  api,
}, testInfo) => {
  test.slow();
  const run = runId(testInfo.project.name);
  const arne = await friend(api, await openContext('arne'), 'Arne', run);
  const harald = await friend(api, await openContext('harald'), 'Harald', run);
  const start = (n: number) => api('POST', `/games${OLD}`, { credential: arne.credential, data: { friendEmail: `old${n}-${run}@example.test`, type: 'chess' }, expect: 201 });
  const first = await start(1);
  const second = await start(2);

  // The first old link works as it always did: opening it joins, with nothing to accept.
  await harald.page.goto(`/#/join/${first.invitation.token}`);
  await openTable(harald.page);
  await expect(harald.page.getByRole('region', { name: `Chess: you vs ${arne.name}` })).toBeVisible();

  // In Arne's lobby the joined game cannot be cancelled; the waiting one can.
  await openLobby(arne.page);
  await expect(ongoingGames(arne.page)).toHaveCount(2);
  await openSection(arne.page, 'Game');
  await expect(arne.page.getByRole('button', { name: 'Cancel invitation…' })).toHaveCount(1);
  // He saves an opening move on the waiting game, then cancels from its page.
  await openTable(arne.page, `/#/game/${second.game.id}`);
  await arne.page.locator('[data-square="e2"]').click();
  await arne.page.locator('[data-square="e4"]').click();
  await expect(arne.page.getByRole('status')).toContainText('Your move is saved', SYNC);
  await openSection(arne.page, 'Game');
  await arne.page.getByRole('button', { name: 'Cancel invitation…' }).focus();
  await arne.page.keyboard.press('Enter');
  const confirm = arne.page.getByRole('group', { name: 'Confirm cancelling the invitation' });
  await expect(confirm).toContainText('together with the opening move you saved, and the link stops working. Nothing is recorded as a win or a loss.');
  await confirm.getByRole('button', { name: 'Cancel invitation' }).click();
  await expect(arne.page.getByText('Invitation cancelled. The game is removed and its link no longer works.')).toBeVisible(SYNC);
  await expect(ongoingGames(arne.page)).toHaveCount(1);
  await openSection(arne.page, 'Game');
  await expect(arne.page.getByRole('button', { name: 'Cancel invitation…' })).toHaveCount(0);

  // Its link is dead, the joined game is untouched, and nothing went into anyone's history.
  await api('POST', `/invitations/redeem${OLD}`, { credential: harald.credential, data: { token: second.invitation.token }, expect: 404 });
  const games = await gamesOf(api, arne);
  expect(games.map((g) => g.id)).toEqual([first.game.id]);
  expect((await api('GET', `/history${OLD}`, { credential: arne.credential, expect: 200 })).history).toHaveLength(0);
});
