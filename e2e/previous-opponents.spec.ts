// Starting games with someone already played (#73): pick them by name, no email or invitation.
// Two players in independent browsers against the real backend; the first game uses the usual
// email invitation, every later one only the picker.
import type { Page } from '@playwright/test';
import { acceptOnPage, expect, LOAD_BUDGET, lobbyLoaded, ongoingGames, openLobby, openTable, showTab, test, uniqueName, startGame } from './fixtures';

const SYNC = { timeout: LOAD_BUDGET };
const square = (page: Page, name: string) => page.locator(`[data-square="${name}"]`);

async function move(page: Page, from: string, to: string) {
  await square(page, from).click();
  await square(page, to).click();
}

async function onboard(page: Page, name: string, email: string) {
  await page.getByLabel('Your email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Create my player' }).click();
}

test('play again by name: both game types, no email, a lost reply retried into one game', async ({ openContext, api }, testInfo) => {
  const ARNE = uniqueName('Arne'), HARALD = uniqueName('Harald');
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const arne = await (await openContext('arne')).newPage();
  const harald = await (await openContext('harald')).newPage();

  // First game the usual way: Arne invites Harald by email and Harald joins. Nobody to pick yet.
  await arne.goto('/');
  await onboard(arne, ARNE, `arne-${run}@example.test`);
  await startGame(arne);
  await expect(arne.getByText('Looking for people you can play with…')).toBeHidden();
  await expect(arne.getByRole('group', { name: 'Play with' })).toHaveCount(0);
  await arne.getByLabel('Friend’s email').fill(`harald-${run}@example.test`);
  await arne.getByRole('button', { name: 'Create challenge link' }).click();
  const link = await arne.getByLabel('Invitation link', { exact: true }).first().inputValue();
  await harald.goto(link);
  await onboard(harald, HARALD, `harald-${run}@example.test`);
  await acceptOnPage(harald);
  const identity = JSON.parse((await arne.evaluate(() => localStorage.getItem('friendlygames.identity')))!);

  // That game is still going. Back in the lobby Arne finds Harald by name, nobody chosen.
  await openLobby(arne);
  await startGame(arne);
  const picker = arne.getByRole('group', { name: 'Play with' });
  const haraldOption = picker.getByRole('radio', { name: HARALD, exact: true });
  await expect(haraldOption).not.toBeChecked();
  await expect(haraldOption).toHaveAccessibleDescription(/^1 game together · Last shared game /);
  await expect(arne.getByRole('button', { name: 'Send challenge' })).toBeDisabled();
  await expect(arne.getByLabel('Friend’s email')).toHaveCount(0);

  // Chess (the default) with Harald, by name: a challenge, with no email and no link (#134).
  await haraldOption.check();
  await expect(arne.getByText(`You play White and ${HARALD} plays Black`, { exact: false })).toBeVisible();
  await arne.getByRole('button', { name: 'Send challenge' }).click();
  await expect(arne.getByText(`Challenge sent to ${HARALD}.`, { exact: false })).toBeVisible();
  await showTab(arne, 'Waiting');
  await expect(arne.getByRole('list', { name: 'Challenges waiting for others' }).getByRole('listitem')).toHaveCount(1, { timeout: 30_000 });
  await expect(arne.getByRole('list', { name: 'Challenges waiting for others' }).getByLabel('Invitation link')).toHaveCount(0);

  // Harald finds it in his lobby without any link, accepts, and is at the table as Black.
  await openLobby(harald);
  await expect(ongoingGames(harald)).toHaveCount(1);
  await harald.getByRole('list', { name: 'Challenges to answer' }).getByRole('button', { name: 'Accept' }).click();
  await openTable(harald);
  await expect(harald.getByRole('region', { name: `Chess: you vs ${ARNE}` })).toBeVisible();
  const chessId = harald.url().split('/game/')[1];

  // Arne opens it from his lobby and plays; Harald answers.
  await openTable(arne, `/#/game/${chessId}`);
  await expect(arne.getByRole('region', { name: `Chess: you vs ${HARALD}` })).toBeVisible();
  await expect(arne.getByRole('status')).toHaveText('Your move');
  await move(arne, 'e2', 'e4');
  await expect(arne.getByRole('status')).toHaveText(`${HARALD}’s move`);
  await expect(harald.getByRole('status')).toHaveText('Your move', SYNC);
  await move(harald, 'e7', 'e5');
  await expect(arne.getByRole('status')).toHaveText('Your move', SYNC);
  await expect(square(arne, 'e5')).toHaveAccessibleName('e5, black pawn');

  // Fischer Random with Harald after a refresh. The challenge is made but the reply is lost;
  // trying again with the same choice finds that one challenge.
  await openLobby(arne);
  await arne.reload();
  await lobbyLoaded(arne);
  await startGame(arne);
  await arne.getByRole('radio', { name: 'Fischer Random (Chess960)' }).check();
  await expect(picker.getByRole('radio', { name: HARALD, exact: true })).toHaveAccessibleDescription(/^2 games together/);
  await picker.getByRole('radio', { name: HARALD, exact: true }).check();
  await arne.route('**/game-api/challenges?*', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch(); // committed on the server
    await route.abort('connectionreset'); // the answer never arrives, nor do automatic repeats
  });
  await arne.getByRole('button', { name: 'Send challenge' }).click();
  await expect(arne.getByText(/Couldn’t confirm whether the game was created/)).toBeVisible();
  await arne.unroute('**/game-api/challenges?*');
  await arne.getByRole('button', { name: 'Try again' }).click();
  await expect(arne.getByText(`Challenge sent to ${HARALD}.`, { exact: false })).toBeVisible();

  // Exactly one challenge was made, and no game yet: two games in progress between them.
  const NEW_SITE = '?types=chess,chess960&contract=2';
  expect((await api('GET', `/challenges${NEW_SITE}`, { credential: identity.credential, expect: 200 })).outgoing).toHaveLength(1);
  expect((await api('GET', `/games${NEW_SITE}`, { credential: identity.credential, expect: 200 })).games).toHaveLength(2);

  // Harald sees it labelled, accepts, and gets Black.
  await openLobby(harald);
  await expect(harald.getByRole('list', { name: 'Challenges to answer' }).getByText(`${ARNE} challenges you to Fischer Random`)).toBeVisible();
  await harald.getByRole('list', { name: 'Challenges to answer' }).getByRole('button', { name: 'Accept' }).click();
  await openTable(harald);
  await expect(harald.getByRole('region', { name: `Fischer Random: you vs ${ARNE}` })).toBeVisible();
  await expect(harald.getByRole('status')).toHaveText(`${ARNE}’s move`);
  const { games } = await api('GET', `/games${NEW_SITE}`, { credential: identity.credential, expect: 200 });
  expect(games.filter((g: { type: string }) => g.type === 'chess960')).toHaveLength(1);
  expect(games.filter((g: { status: string }) => g.status !== 'finished')).toHaveLength(3);
});

test('Invite someone new stays available next to known names', async ({ openContext, api }, testInfo) => {
  const ARNE = uniqueName('Arne'), HARALD = uniqueName('Harald');
  const run = `${Date.now()}-${testInfo.project.name}`;
  const page = await (await openContext('arne')).newPage();
  await page.goto('/');
  await onboard(page, ARNE, `arne-${run}@example.test`);
  await expect(page.getByRole('heading', { name: 'Your games' })).toBeVisible();
  const identity = JSON.parse((await page.evaluate(() => localStorage.getItem('friendlygames.identity')))!);

  // A seated game with Harald, set up through the API.
  const { invitation } = await api('POST', '/games?types=chess', {
    credential: identity.credential,
    data: { friendEmail: `harald-${run}@example.test`, type: 'chess' },
    expect: 201,
  });
  const harald = await api('POST', '/players', { data: { email: `harald-${run}@example.test`, displayName: HARALD }, expect: 201 });
  await api('POST', '/invitations/redeem?types=chess', { credential: harald.deviceCredential, data: { token: invitation.token }, expect: 200 });

  await openLobby(page);
  await startGame(page);
  await expect(page.getByRole('radio', { name: HARALD, exact: true })).not.toBeChecked();
  await page.getByRole('radio', { name: 'Invite someone new' }).check();
  await page.getByLabel('Friend’s email').fill(`someone-${run}@example.test`);
  await page.getByRole('button', { name: 'Create challenge link' }).click();
  await expect(page.getByText('Your Chess challenge is ready. The game starts when your friend accepts; you play White.')).toBeVisible();
  await expect(page.getByLabel('Invitation link', { exact: true }).first()).toHaveValue(/#\/challenge\/[A-Za-z0-9_-]{43}$/);
});

test('a long unbroken name wraps inside the picker and the matchup line on a 320px phone', async ({ openContext, api }, testInfo) => {
  const ARNE = uniqueName('Arne');
  // 40 characters, the longest name allowed, with no space or hyphen to break at.
  const LONG = `Wilbursjefesen${crypto.randomUUID().replaceAll('-', '')}`.slice(0, 40);
  const run = `${Date.now()}-${testInfo.project.name}`;
  const page = await (await openContext('arne')).newPage();
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');
  await onboard(page, ARNE, `arne-${run}@example.test`);
  await expect(page.getByRole('heading', { name: 'Your games' })).toBeVisible();
  const identity = JSON.parse((await page.evaluate(() => localStorage.getItem('friendlygames.identity')))!);
  const { invitation } = await api('POST', '/games?types=chess', {
    credential: identity.credential,
    data: { friendEmail: `long-${run}@example.test`, type: 'chess' },
    expect: 201,
  });
  const friend = await api('POST', '/players', { data: { email: `long-${run}@example.test`, displayName: LONG }, expect: 201 });
  await api('POST', '/invitations/redeem?types=chess', { credential: friend.deviceCredential, data: { token: invitation.token }, expect: 200 });

  await openLobby(page);
  await startGame(page);
  await page.getByRole('radio', { name: LONG, exact: true }).check();
  const matchup = page.getByText(`You play White and ${LONG} plays Black`, { exact: false });
  await expect(matchup).toBeVisible();
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Start a game' }) });
  const cardBox = (await card.boundingBox())!;
  for (const element of [matchup, page.locator('.opponent-option', { hasText: LONG })]) {
    expect(await element.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const box = (await element.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
