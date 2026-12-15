// Two players in independent browser contexts, against the real local backend (`supabase start`).
import type { Page } from '@playwright/test';
import { acceptLink, acceptOnPage, expect, finishedWith, LOAD_BUDGET, lobbyTab, ongoingGames, openLobby, openOnlyGame, openTable, showTab, test, theirTurn, uniqueName, startGame, openSection } from './fixtures';

const square = (page: Page, name: string) => page.locator(`[data-square="${name}"]`);

async function move(page: Page, from: string, to: string) {
  await square(page, from).click();
  await square(page, to).click();
}

/** A new email: enter it, then give a name to create the player. */
async function onboard(page: Page, name: string, email: string) {
  await enterEmail(page, email);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Create my player' }).click();
}

/** Email entry (#29): an email that belongs to a player opens that player, no name needed. */
async function enterEmail(page: Page, email: string) {
  await page.getByLabel('Your email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
}

// Game requests end in `?types=…` (#53), so a route for a whole path ends in `?*`.
// Seeing the other player's change takes one 4 s poll plus one server call, so the same
// budget as a fresh load covers it (see LOAD_BUDGET in fixtures.ts).
const SYNC = { timeout: LOAD_BUDGET };

/**
 * Until the route is removed, let matching requests reach the server and commit, then lose
 * their responses. All of them, so the app's automatic repeats are lost too.
 */
async function loseResponses(page: Page, url: string, method = 'POST') {
  await page.route(url, async (route) => {
    if (route.request().method() !== method) return route.continue();
    await route.fetch(); // the server receives and commits it
    await route.abort('connectionreset'); // the client never sees the answer
  });
}

/** Answer the next matching request with 503 without it reaching the server, as a restarting worker does. */
async function rejectNextOnce(page: Page, url: string, method = 'POST') {
  let rejected = false;
  await page.route(url, async (route) => {
    if (rejected || route.request().method() !== method) return route.continue();
    rejected = true;
    await route.fulfill({ status: 503, body: '' });
  });
}

test('two players create, join, play, refresh, recover from a failed send and resign', async ({ openContext }, testInfo) => {
  const ARNE = uniqueName('Arne'), HARALD = uniqueName('Harald');
  // A long journey: about 30 server round trips, measured at 21 s median and 25.7 s max, too
  // close to Playwright's 30 s default. test.slow() allows 90 s.
  test.slow();
  const arneContext = await openContext('arne');
  const haraldContext = await openContext('harald');
  // Harald's browser behaves like a phone on the dev server's LAN address (plain HTTP, not a
  // secure context), where crypto.randomUUID does not exist.
  await haraldContext.addInitScript(() => {
    Object.defineProperty(crypto, 'randomUUID', { value: undefined });
  });
  const arne = await arneContext.newPage();
  const harald = await haraldContext.newPage();
  const run = `${Date.now()}-${testInfo.project.name}`;

  // Arne arrives, introduces himself and invites Harald.
  await arne.goto('/');
  await onboard(arne, ARNE, `arne-${run}@example.test`);
  await startGame(arne);
  await arne.getByLabel('Friend’s email').fill(`harald-${run}@example.test`);

  // The challenge is created, but the answer (with the only copy of the link) is lost.
  await loseResponses(arne, '**/game-api/challenges?*');
  await arne.getByRole('button', { name: 'Create challenge link' }).click();
  await expect(arne.getByText(/Couldn’t confirm whether the game was created/)).toBeVisible();
  await arne.unroute('**/game-api/challenges?*');
  // Retrying finds the same challenge and issues a working link; no second one appears, and no game yet.
  await arne.getByRole('button', { name: 'Try again' }).click();
  const link = await arne.getByLabel('Invitation link', { exact: true }).first().inputValue();
  expect(link).toMatch(/#\/challenge\/[A-Za-z0-9_-]{43}$/);
  await showTab(arne, 'Waiting');
  await expect(arne.getByRole('list', { name: 'Challenges waiting for others' }).getByRole('listitem')).toHaveCount(1);
  await expect(ongoingGames(arne)).toHaveCount(0);

  // Harald opens the link on his own device, sees who invites him, introduces himself, accepts
  // (#134) and lands at the table as Black.
  await harald.goto(link);
  await expect(harald.getByRole('heading', { name: `${ARNE} challenges you to Chess` })).toBeVisible();
  await onboard(harald, HARALD, `harald-${run}@example.test`);
  await acceptOnPage(harald);
  await expect(harald.getByRole('status')).toHaveText(`${ARNE}’s move`);
  expect(harald.url()).not.toContain('/challenge/'); // the token is not left in the address bar

  // Arne's lobby learns that the game has started, and he goes to the table.
  await openOnlyGame(arne);
  await expect(harald.getByRole('gridcell').first()).toHaveAccessibleName('h1, white rook');

  // Arne sees Harald arrive, and they exchange moves.
  await expect(arne.getByRole('status')).toHaveText('Your move', SYNC);
  await move(arne, 'e2', 'e4');
  await expect(arne.getByRole('status')).toHaveText(`${HARALD}’s move`);
  await expect(square(harald, 'e4')).toHaveAccessibleName('e4, white pawn', SYNC);
  await expect(harald.getByRole('status')).toHaveText('Your move');
  await move(harald, 'e7', 'e5');
  await expect(square(arne, 'e5')).toHaveAccessibleName('e5, black pawn', SYNC);

  // Both close and come back: the game resumes from the server.
  await Promise.all([arne.reload(), harald.reload()]);
  await Promise.all([openTable(arne), openTable(harald)]);
  await openSection(arne, 'Moves');
  await expect(arne.getByRole('list', { name: 'Moves' })).toContainText('e4');
  await expect(arne.getByRole('list', { name: 'Moves' })).toContainText('e5');
  await expect(arne.getByRole('status')).toHaveText('Your move');
  await expect(square(harald, 'e5')).toHaveAccessibleName('e5, black pawn');

  // Arne's move is saved, but the answer is lost: the page doesn't claim either outcome,
  // and Retry (same request ID) confirms it without playing it twice.
  // Reads are cut too, so polling cannot settle the move before the player uses Retry.
  await loseResponses(arne, '**/game-api/games/*/actions?*');
  await arne.route('**/game-api/games/*', (route) =>
    route.request().method() === 'GET' ? route.abort('connectionreset') : route.fallback(),
  );
  await move(arne, 'g1', 'f3');
  await expect(arne.getByText(/Couldn’t confirm whether your move was saved/)).toBeVisible();
  await expect(square(arne, 'g1')).toHaveAccessibleName('g1, white knight'); // last confirmed position
  await arne.unroute('**/game-api/games/*/actions?*');
  await arne.getByRole('button', { name: 'Retry' }).click();
  await arne.unroute('**/game-api/games/*');
  await expect(arne.getByRole('status')).toHaveText(`${HARALD}’s move`);
  await expect(square(arne, 'f3')).toHaveAccessibleName('f3, white knight');
  await expect(square(harald, 'f3')).toHaveAccessibleName('f3, white knight', SYNC);
  await openSection(harald, 'Moves');
  await expect(harald.getByRole('list', { name: 'Moves' }).getByText('Nf3')).toHaveCount(1);

  // Both lobbies list the game.
  await openLobby(arne);
  // It is Harald's move, so Arne finds it under Waiting, and only there (#156).
  await expect(ongoingGames(arne)).toHaveCount(1);
  await showTab(arne, 'Waiting');
  await expect(theirTurn(arne)).toContainText(`vs ${HARALD}`);
  await expect(theirTurn(arne)).toContainText(`${HARALD}’s move`);
  await arne.goBack();

  // Harald resigns after confirming; Arne sees the result.
  await openSection(harald, 'Game');
  await harald.getByRole('button', { name: 'Resign…' }).click();
  await harald.getByRole('button', { name: 'Resign', exact: true }).click();
  await expect(harald.getByRole('status')).toHaveText(`You resigned. ${ARNE} wins`);
  await expect(arne.getByRole('status')).toHaveText(`${HARALD} resigned. You win`, SYNC);
});

test('a move from an outdated tab is refused and the tab catches up', async ({ openContext, api }, testInfo) => {
  const ARNE = uniqueName('Arne'), HARALD = uniqueName('Harald');
  const run = `${Date.now()}-${testInfo.project.name}`;
  const createPlayer = (displayName: string) =>
    api('POST', '/players', { data: { displayName, email: `${displayName}-${run}@example.test` }, expect: 201 });
  const arne = await createPlayer(ARNE);
  const harald = await createPlayer(HARALD);
  const created = await api('POST', '/games', {
    credential: arne.deviceCredential,
    data: { friendEmail: `harald-${run}@example.test` },
    expect: 201,
  });
  await api('POST', '/invitations/redeem', {
    credential: harald.deviceCredential,
    data: { token: created.invitation.token },
    expect: 200,
  });

  // Arne has the game open in two tabs of the same browser.
  const context = await openContext('arne', {
    playerId: arne.player.id,
    displayName: ARNE,
    credential: arne.deviceCredential,
  });
  const [first, second] = [await context.newPage(), await context.newPage()];
  for (const page of [first, second]) {
    await openTable(page, `/#/game/${created.game.id}`);
    await expect(page.getByRole('status')).toHaveText('Your move');
  }

  // The second tab stops hearing from the server, so it still thinks it is Arne's move.
  await second.route('**/game-api/games/*', (route) =>
    route.request().method() === 'GET' ? route.abort() : route.continue(),
  );
  await move(first, 'e2', 'e4');
  await expect(first.getByRole('status')).toHaveText(`${HARALD}’s move`);

  await move(second, 'd2', 'd4');
  await expect(second.getByText('The game changed before your move was saved. Here’s the latest position.')).toBeVisible();
  await expect(square(second, 'e4')).toHaveAccessibleName('e4, white pawn');
  await expect(square(second, 'd4')).toHaveAccessibleName('d4, empty');
  await expect(second.getByRole('status')).toHaveText(`${HARALD}’s move`);
});

test('the creator can make a new invitation link from a device without one', async ({ openContext, api }, testInfo) => {
  const ARNE = uniqueName('Arne'), HARALD = uniqueName('Harald');
  const run = `${Date.now()}-${testInfo.project.name}`;
  const arne = await api('POST', '/players', {
    data: { displayName: ARNE, email: `arne-${run}@example.test` },
    expect: 201,
  });
  // A game exists, but its link never reached this browser.
  const created = await api('POST', '/games', {
    credential: arne.deviceCredential,
    data: { friendEmail: `harald-${run}@example.test` },
    expect: 201,
  });

  const arneContext = await openContext('arne', {
    playerId: arne.player.id,
    displayName: ARNE,
    credential: arne.deviceCredential,
  });
  const page = await arneContext.newPage();
  await openTable(page, `/#/game/${created.game.id}`);
  await page.getByRole('button', { name: 'Make a new invitation link' }).click();
  const link = await page.getByLabel('Invitation link', { exact: true }).inputValue();
  expect(link).not.toContain(created.invitation.token);

  const haraldContext = await openContext('harald');
  const harald = await haraldContext.newPage();
  await harald.goto(link);
  await onboard(harald, HARALD, `harald-${run}@example.test`);
  await openTable(harald); // after onboarding: redeem the invitation, then load the game
  await expect(harald.getByRole('status')).toHaveText(`${ARNE}’s move`);
  await expect(page.getByRole('status')).toHaveText('Your move', SYNC);
});

test('finished games become shared history: checkmate, resignation, review and play again', async ({ openContext }, testInfo) => {
  const ARNE = uniqueName('Arne'), HARALD = uniqueName('Harald');
  // A long journey: measured at 25 s median and 27.5 s max against the 30 s default. 90 s.
  test.slow();
  const arneContext = await openContext('arne');
  const haraldContext = await openContext('harald');
  const arne = await arneContext.newPage();
  const harald = await haraldContext.newPage();
  const run = `${Date.now()}-${testInfo.project.name}`;

  await arne.goto('/');
  await onboard(arne, ARNE, `arne-${run}@example.test`);
  await startGame(arne);
  await arne.getByLabel('Friend’s email').fill(`harald-${run}@example.test`);
  await arne.getByRole('button', { name: 'Create challenge link' }).click();
  const link = await arne.getByLabel('Invitation link', { exact: true }).first().inputValue();
  await harald.goto(link);
  await onboard(harald, HARALD, `harald-${run}@example.test`);
  await acceptOnPage(harald);
  await openOnlyGame(arne);
  await expect(arne.getByRole('status')).toHaveText('Your move', SYNC);

  // Game 1: Harald mates Arne.
  await move(arne, 'f2', 'f3');
  await expect(harald.getByRole('status')).toHaveText('Your move', SYNC);
  await move(harald, 'e7', 'e5');
  await expect(arne.getByRole('status')).toHaveText('Your move', SYNC);
  await move(arne, 'g2', 'g4');
  await expect(harald.getByRole('status')).toHaveText('Your move', SYNC);
  await move(harald, 'd8', 'h4');
  await expect(harald.getByRole('status')).toHaveText('Checkmate. You win');
  await expect(arne.getByRole('status')).toHaveText(`Checkmate. ${HARALD} wins`, SYNC);
  const firstGame = arne.url();

  // Arne asks to play again: a rematch challenge (#134). Harald, on the same finished game,
  // is offered it and accepts, now as White; Arne is then led to the same new game.
  await arne.getByRole('button', { name: 'Play again (you take Black)' }).click();
  await expect(arne.getByRole('list', { name: 'Rematch' }).getByText(`Your Chess challenge to ${HARALD}`)).toBeVisible();
  expect(arne.url()).toBe(firstGame);
  const offered = harald.getByRole('list', { name: 'Rematch' });
  await expect(offered.getByText(`${ARNE} challenges you to Chess`)).toBeVisible({ timeout: 30_000 });
  await offered.getByRole('button', { name: 'Accept' }).click();
  await expect(harald).not.toHaveURL(firstGame);
  await openTable(harald);
  await expect(harald.getByRole('status')).toHaveText('Your move');
  await expect(arne.getByRole('link', { name: 'Go to the rematch' })).toBeVisible({ timeout: 30_000 });
  await arne.getByRole('link', { name: 'Go to the rematch' }).click();
  expect(arne.url()).toBe(harald.url());
  await expect(arne.getByRole('status')).toHaveText(`${HARALD}’s move`);

  // Game 2: Harald opens and then resigns.
  await move(harald, 'e2', 'e4');
  await openTable(harald); // after onboarding: redeem the invitation, then load the game
  await expect(harald.getByRole('status')).toHaveText(`${ARNE}’s move`);
  await openSection(harald, 'Game');
  await harald.getByRole('button', { name: 'Resign…' }).click();
  await harald.getByRole('button', { name: 'Resign', exact: true }).click();
  await expect(arne.getByRole('status')).toHaveText(`${HARALD} resigned. You win`, SYNC);

  // After a refresh, both histories show both games and an exact tally.
  for (const [page, opponent] of [[arne, HARALD], [harald, ARNE]] as const) {
    await openLobby(page);
    const row = await finishedWith(page, `With ${opponent}`);
    await expect(row.locator('.finished-friend-tally')).toHaveText(`You 1 · Draws 0 · ${opponent} 1`);
    const games = row.getByRole('list', { name: `Finished games with ${opponent}` }).getByRole('link');
    await expect(games).toHaveCount(2);
    // Finished counts games, each once.
    await expect(lobbyTab(page, 'Finished')).toHaveAccessibleName(/, 2 games$/);
  }
  const arneGames = arne.getByRole('list', { name: `Finished games with ${HARALD}` }).getByRole('link');
  await expect(arneGames.nth(0)).toContainText('You won by resignation · 1 moves');
  await expect(arneGames.nth(1)).toContainText(`${HARALD} won by checkmate · 4 moves`);

  // Reopen the first game: read-only, unchanged, and every position can be inspected.
  await arneGames.nth(1).click();
  expect(arne.url()).toBe(firstGame);
  await expect(arne.getByRole('status')).toHaveText(`Checkmate. ${HARALD} wins`);
  await openSection(arne, 'Moves');
  await expect(arne.getByRole('list', { name: 'Moves' })).toHaveText(/1\.f3e52\.g4Qh4#/);
  await expect(arne.getByRole('link', { name: 'Go to the rematch' })).toBeVisible();
  await arne.getByRole('button', { name: 'Previous move' }).click();
  await expect(square(arne, 'h4')).toHaveAccessibleName('h4, empty');
  await openSection(arne, 'Moves');
  await arne.getByRole('button', { name: 'Move 1, White: f3' }).click();
  await expect(square(arne, 'f3')).toHaveAccessibleName('f3, white pawn');
  await expect(square(arne, 'e5')).toHaveAccessibleName('e5, empty');
  await square(arne, 'e2').click();
  await expect(square(arne, 'e2')).toHaveAccessibleName('e2, white pawn'); // nothing selectable

});

test('momentary server failures: safe requests are repeated, including email entry', async ({ openContext, api }, testInfo) => {
  const ARNE = uniqueName('Arne'), HARALD = uniqueName('Harald');
  const run = `${Date.now()}-${testInfo.project.name}`;
  const context = await openContext('arne');
  const arne = await context.newPage();

  // Email entry answers 503 once. Repeating it is safe (it reaches the same player), so the app
  // repeats it and the player never sees the failure.
  let entries = 0;
  arne.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/game-api/players')) entries++;
  });
  await rejectNextOnce(arne, '**/game-api/players');
  await arne.goto('/');
  await onboard(arne, ARNE, `arne-${run}@example.test`);
  await expect(arne.getByRole('heading', { name: 'Your games' })).toBeVisible();
  await expect(arne.getByText(/Couldn’t reach the game server/)).toHaveCount(0);
  expect(entries).toBe(3); // email (503, repeated → new email), then email and name

  // Creating a game: the same once.
  await rejectNextOnce(arne, '**/game-api/challenges?*');
  await startGame(arne);
  await arne.getByLabel('Friend’s email').fill(`harald-${run}@example.test`);
  await arne.getByRole('button', { name: 'Create challenge link' }).click();
  const link = await arne.getByLabel('Invitation link', { exact: true }).first().inputValue();
  expect(link).toMatch(/#\/challenge\/[A-Za-z0-9_-]{43}$/);
  await expect(arne.getByText(/Couldn’t confirm/)).toHaveCount(0);

  // Play again on a finished game: the same once, and the player still lands in the rematch.
  const identity = JSON.parse((await arne.evaluate(() => localStorage.getItem('friendlygames.identity')))!);
  const harald = await api('POST', '/players', { data: { displayName: HARALD, email: `harald-${run}@example.test` }, expect: 201 });
  const game = await acceptLink(api, harald.deviceCredential, link);
  let revision = game.revision;
  for (const [credential, from, to] of [
    [identity.credential, 'f2', 'f3'],
    [harald.deviceCredential, 'e7', 'e5'],
    [identity.credential, 'g2', 'g4'],
    [harald.deviceCredential, 'd8', 'h4'],
  ]) {
    const result = await api('POST', `/games/${game.id}/actions`, {
      credential,
      data: { requestId: crypto.randomUUID(), expectedRevision: revision, action: { type: 'move', from, to } },
      expect: 200,
    });
    revision = result.game.revision;
  }
  await openTable(arne, `/#/game/${game.id}`);
  await expect(arne.getByRole('status')).toHaveText(`Checkmate. ${HARALD} wins`);
  await rejectNextOnce(arne, '**/game-api/challenges?*');
  await arne.getByRole('button', { name: 'Play again (you take Black)' }).click();
  await expect(arne.getByRole('list', { name: 'Rematch' }).getByText(`Your Chess challenge to ${HARALD}`)).toBeVisible();
  await expect(arne.getByText(/Couldn’t confirm/)).toHaveCount(0);
});

test('the same email opens the same player in a second browser; both keep playing', async ({ openContext, api }, testInfo) => {
  const ARNE = uniqueName('Arne'), HARALD = uniqueName('Harald');
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const email = `arne-${run}@example.test`;
  const laptop = await (await openContext('laptop')).newPage();
  const phone = await (await openContext('phone')).newPage();

  // Arne starts on his laptop and plays a move against Harald (set up through the API).
  await laptop.goto('/');
  await onboard(laptop, ARNE, email);
  await startGame(laptop);
  await laptop.getByLabel('Friend’s email').fill(`harald-${run}@example.test`);
  await laptop.getByRole('button', { name: 'Create challenge link' }).click();
  const link = await laptop.getByLabel('Invitation link', { exact: true }).first().inputValue();
  const harald = await api('POST', '/players', { data: { displayName: HARALD, email: `harald-${run}@example.test` }, expect: 201 });
  const game = await acceptLink(api, harald.deviceCredential, link);
  await openTable(laptop, `/#/game/${game.id}`);
  await move(laptop, 'e2', 'e4');
  await expect(laptop.getByRole('status')).toHaveText(`${HARALD}’s move`);
  await api('POST', `/games/${game.id}/actions`, {
    credential: harald.deviceCredential,
    data: { requestId: crypto.randomUUID(), expectedRevision: game.revision + 1, action: { type: 'move', from: 'e7', to: 'e5' } },
    expect: 200,
  });

  // On his phone he types the same email, differently cased: no name asked, same player.
  await phone.goto('/');
  await enterEmail(phone, `  ${email.toUpperCase()} `);
  await expect(phone.getByRole('heading', { name: 'Your games' })).toBeVisible();
  await expect(phone.getByLabel('Your name')).toHaveCount(0);
  const ids = await Promise.all(
    [laptop, phone].map((page) => page.evaluate(() => JSON.parse(localStorage.getItem('friendlygames.identity')!))),
  );
  expect(ids[1].playerId).toBe(ids[0].playerId);
  expect(ids[1].displayName).toBe(ARNE);
  expect(ids[1].credential).not.toBe(ids[0].credential);

  // The phone sees the same game and moves, and plays the next one.
  await openTable(phone, `/#/game/${game.id}`);
  await openSection(phone, 'Moves');
  await expect(phone.getByRole('list', { name: 'Moves' })).toContainText('e4');
  await expect(phone.getByRole('list', { name: 'Moves' })).toContainText('e5');
  await expect(phone.getByRole('status')).toHaveText('Your move');
  await move(phone, 'g1', 'f3');
  await expect(phone.getByRole('status')).toHaveText(`${HARALD}’s move`);

  // The laptop is still signed in and sees the phone's move.
  await laptop.reload();
  await openTable(laptop);
  await expect(square(laptop, 'f3')).toHaveAccessibleName('f3, white knight');
  await expect(laptop.getByRole('status')).toHaveText(`${HARALD}’s move`);
});

test('clearing a browser and entering the email again reopens the same player', async ({ openContext }, testInfo) => {
  const ARNE = uniqueName('Arne');
  const run = `${Date.now()}-${testInfo.project.name}`;
  const email = `again-${run}@example.test`;
  const page = await (await openContext('again')).newPage();
  await page.goto('/');
  await onboard(page, ARNE, email);
  await expect(page.getByRole('heading', { name: 'Your games' })).toBeVisible();
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('friendlygames.identity')!));

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await enterEmail(page, email);
  await expect(page.getByRole('heading', { name: 'Your games' })).toBeVisible();
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('friendlygames.identity')!));
  expect(after).toMatchObject({ playerId: before.playerId, displayName: ARNE });
});

test('an invited player who already has a player joins as that player from another browser', async ({ openContext, api }, testInfo) => {
  const HOST = uniqueName('Host'), GUEST = uniqueName('Guest');
  const run = `${Date.now()}-${testInfo.project.name}`;
  const host = await api('POST', '/players', { data: { displayName: HOST, email: `host-${run}@example.test` }, expect: 201 });
  const guest = await api('POST', '/players', { data: { displayName: GUEST, email: `guest-${run}@example.test` }, expect: 201 });
  const created = await api('POST', '/games', {
    credential: host.deviceCredential,
    data: { friendEmail: `guest-${run}@example.test` },
    expect: 201,
  });

  const page = await (await openContext('guest-elsewhere')).newPage();
  await page.goto(`/#/join/${created.invitation.token}`);
  await expect(page.getByRole('heading', { name: 'You’re invited to a game' })).toBeVisible();
  await enterEmail(page, `guest-${run}@example.test`);
  await openTable(page);
  await expect(page.getByRole('status')).toHaveText(`${HOST}’s move`);

  // Seated as the existing Guest player; no second player, and the host is still White.
  const game = await api('GET', `/games/${created.game.id}`, { credential: host.deviceCredential });
  expect(game.game.status).toBe('active');
  expect(game.game.players).toEqual({
    white: { id: host.player.id, displayName: HOST },
    black: { id: guest.player.id, displayName: GUEST },
  });
});

test('a game from before challenges: the creator opens while waiting; the friend joins later; captures show for both (#33, #44)', async ({ openContext, api }, testInfo) => {
  const ARNE = uniqueName('Arne'), HARALD = uniqueName('Harald');
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const arne = await (await openContext('arne')).newPage();
  const harald = await (await openContext('harald')).newPage();

  // Arne has a game made before challenges (through the API, as an older site made it) that
  // still waits for Harald. He goes to the table and gets its link on this device.
  await arne.goto('/');
  await onboard(arne, ARNE, `arne-${run}@example.test`);
  await expect(arne.getByRole('heading', { name: 'Your games' })).toBeVisible();
  const identity = JSON.parse((await arne.evaluate(() => localStorage.getItem('friendlygames.identity')))!);
  const created = await api('POST', '/games', { credential: identity.credential, data: { friendEmail: `harald-${run}@example.test` }, expect: 201 });
  await openTable(arne, `/#/game/${created.game.id}`);
  await arne.getByRole('button', { name: 'Make a new invitation link' }).click();
  const link = await arne.getByLabel('Invitation link', { exact: true }).inputValue();
  expect(link).toMatch(/#\/join\/[A-Za-z0-9_-]{43}$/);
  await expect(arne.getByRole('status')).toHaveText('Your move. Your friend can join at any time');

  // He plays the opening; it is saved and the game keeps waiting for Harald.
  await move(arne, 'e2', 'e4');
  await expect(arne.getByRole('status')).toHaveText('Your move is saved. Waiting for your friend to join');
  await expect(square(arne, 'e4')).toHaveAccessibleName('e4, white pawn');

  // After a refresh: same position, still waiting, the invitation still offered, no second move.
  await arne.reload();
  await openTable(arne);
  await expect(arne.getByRole('status')).toHaveText('Your move is saved. Waiting for your friend to join');
  await expect(square(arne, 'e4')).toHaveAccessibleName('e4, white pawn');
  await expect(arne.getByLabel('Invitation link', { exact: true })).toHaveValue(link);
  await square(arne, 'd2').click();
  await expect(arne.getByText('Your move is saved. Waiting for your friend to join.')).toBeVisible();
  await openSection(arne, 'Game');
  await expect(arne.getByRole('button', { name: 'Resign…' })).toHaveCount(0);

  // Harald joins with the same link, finds the opening and that it is his move.
  await harald.goto(link);
  await onboard(harald, HARALD, `harald-${run}@example.test`);
  await openTable(harald);
  await expect(harald.getByRole('status')).toHaveText('Your move');
  await expect(square(harald, 'e4')).toHaveAccessibleName('e4, white pawn');
  await openSection(harald, 'Moves');
  await expect(harald.getByRole('list', { name: 'Moves' })).toContainText('e4');

  // He replies; Arne sees it and it is White's move again.
  await move(harald, 'd7', 'd5');
  await expect(harald.getByRole('status')).toHaveText(`${ARNE}’s move`);
  await expect(square(arne, 'd5')).toHaveAccessibleName('d5, black pawn', SYNC);
  await expect(arne.getByRole('status')).toHaveText('Your move');

  // Captured pieces (#44). Arne takes on d5, but the answer is lost: the row waits, and Retry
  // (same request ID) adds the pawn exactly once.
  const captures = (page: Page, name: string) =>
    page.locator('.player-plate', { hasText: name }).locator('.player-captures');
  await expect(captures(arne, `${ARNE} (you)`)).toHaveText(/Captured by White:\s*None yet/);
  await loseResponses(arne, '**/game-api/games/*/actions?*');
  await arne.route('**/game-api/games/*', (route) =>
    route.request().method() === 'GET' ? route.abort('connectionreset') : route.fallback(),
  );
  await move(arne, 'e4', 'd5');
  await expect(arne.getByText(/Couldn’t confirm whether your move was saved/)).toBeVisible();
  await expect(captures(arne, `${ARNE} (you)`)).toHaveText(/None yet/);
  await arne.unroute('**/game-api/games/*/actions?*');
  await arne.getByRole('button', { name: 'Retry' }).click();
  await arne.unroute('**/game-api/games/*');
  await expect(arne.getByRole('status')).toHaveText(`${HARALD}’s move`);
  await expect(captures(arne, `${ARNE} (you)`)).toHaveText(/Captured by White:\s*1 black pawn/);

  // Harald recaptures with the queen; both sessions show both rows.
  await expect(captures(harald, ARNE)).toHaveText(/Captured by White:\s*1 black pawn/, SYNC);
  await move(harald, 'd8', 'd5');
  await expect(captures(harald, `${HARALD} (you)`)).toHaveText(/Captured by Black:\s*1 white pawn/);
  await expect(captures(arne, HARALD)).toHaveText(/Captured by Black:\s*1 white pawn/, SYNC);

  // After a refresh they come back from the saved moves, once each.
  await Promise.all([arne.reload(), harald.reload()]);
  await Promise.all([openTable(arne), openTable(harald)]);
  for (const [page, white, black] of [[arne, `${ARNE} (you)`, HARALD], [harald, ARNE, `${HARALD} (you)`]] as const) {
    await expect(captures(page, white)).toHaveText(/Captured by White:\s*1 black pawn$/);
    await expect(captures(page, black)).toHaveText(/Captured by Black:\s*1 white pawn$/);
    await expect(captures(page, white).locator('img')).toHaveCount(1);
  }

  // Finished-game review shows only the captures up to the reviewed move.
  await openSection(harald, 'Game');
  await harald.getByRole('button', { name: 'Resign…' }).click();
  await harald.getByRole('button', { name: 'Resign', exact: true }).click();
  await expect(arne.getByRole('status')).toHaveText(`${HARALD} resigned. You win`, SYNC);
  await arne.getByRole('button', { name: 'Previous move' }).click();
  await expect(captures(arne, `${ARNE} (you)`)).toHaveText(/1 black pawn/);
  await expect(captures(arne, HARALD)).toHaveText(/None yet/);
  await arne.getByRole('button', { name: 'Final position', exact: true }).click();
  await expect(captures(arne, HARALD)).toHaveText(/1 white pawn/);
});

test('a new player whose name is taken is told so and picks another (#76)', async ({ openContext, api }, testInfo) => {
  const TAKEN = uniqueName('Harald'), ARNE = uniqueName('Arne');
  const run = `${Date.now()}-${testInfo.project.name}`;
  await api('POST', '/players', { data: { displayName: TAKEN, email: `taken-${run}@example.test` }, expect: 201 });
  const page = await (await openContext('arne')).newPage();
  await page.goto('/');
  // The same name in other case, with spaces: still taken.
  await onboard(page, `  ${TAKEN.toUpperCase()} `, `arne-${run}@example.test`);
  await expect(page.getByRole('alert')).toHaveText('That name is already in use. Please choose another.');
  await expect(page.getByLabel('Your name')).toBeFocused();
  await expect(page.getByLabel('Your email')).toHaveValue(`arne-${run}@example.test`);

  await page.getByLabel('Your name').fill(ARNE);
  await page.getByRole('button', { name: 'Create my player' }).click();
  await expect(page.getByRole('heading', { name: 'Your games' })).toBeVisible();
  const identity = JSON.parse((await page.evaluate(() => localStorage.getItem('friendlygames.identity')))!);
  expect(identity.displayName).toBe(ARNE);
});
