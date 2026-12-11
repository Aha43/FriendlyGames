// Deleting a profile (#138): independent browsers against the real backend, with throwaway
// players only. A real deletion with chess, Fischer Random and Yatzy shared with others; the
// typed-email confirmation; leaving without deleting; an impact that changed while deciding; a
// lost answer; and the player's other device.
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { expect, openLobby, openTable, test, uniqueName } from './fixtures';

const ALL = '?types=chess,chess960,yatzy';
const NEW = `${ALL}&contract=3`;
type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Identity = { playerId: string; displayName: string; credential: string };
type OpenContext = (who: string, identity?: Identity) => Promise<BrowserContext>;
interface Player {
  name: string;
  email: string;
  identity: Identity;
  page: Page;
}

/** A player made through the API and signed in to their own browser context. */
async function player(api: Api, openContext: OpenContext, who: string, base: string, run: string): Promise<Player> {
  const displayName = uniqueName(base);
  const email = `${base.toLowerCase()}-${run}@example.test`;
  const entered = await api('POST', '/players', { data: { email, displayName }, expect: 201 });
  const identity = { playerId: entered.player.id, displayName, credential: entered.deviceCredential };
  return { name: displayName, email, identity, page: await (await openContext(who, identity)).newPage() };
}

/** A chess-family game between two players, started as a site from before challenges would. */
async function game(api: Api, host: Player, guest: Player, type = 'chess') {
  const made = await api('POST', `/games${ALL}`, { credential: host.identity.credential, data: { friendEmail: guest.email, type }, expect: 201 });
  await api('POST', `/invitations/redeem${ALL}`, { credential: guest.identity.credential, data: { token: made.invitation.token }, expect: 200 });
  return made.game.id as string;
}

const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

/** Own details, then "Delete profile…", with the explanation loaded. */
async function askToDelete(page: Page, name: string) {
  await page.getByRole('button', { name: `Your details, ${name}` }).click();
  await page.getByRole('button', { name: 'Delete profile…' }).click();
  const dialog = page.getByRole('dialog', { name: `Delete your profile, ${name}?` });
  await expect(dialog.getByLabel('Type your email to confirm')).toBeVisible();
  return dialog;
}
const field = (dialog: Locator) => dialog.getByLabel('Type your email to confirm');
const destroy = (dialog: Locator) => dialog.getByRole('button', { name: 'Delete my profile' });

test('a real deletion: confirmed by typed email, the others keep chess, Fischer Random and Yatzy, the other device is signed out, and the email starts afresh', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const keyboard = testInfo.project.name === 'desktop';
  const arne = await player(api, openContext, 'arne', 'Arne', run);
  const harald = await player(api, openContext, 'harald', 'Harald', run);
  const ingrid = await player(api, openContext, 'ingrid', 'Ingrid', run);
  // Arne's other device: the same email entered in another browser.
  const again = await api('POST', '/players', { data: { email: arne.email }, expect: 200 });
  const tablet = await (await openContext('arne-tablet', { ...arne.identity, credential: again.deviceCredential })).newPage();

  // A finished chess game, a Fischer Random game in progress, a Yatzy table for three in progress.
  const finished = await game(api, arne, harald);
  const { game: started } = await api('GET', `/games/${finished}${ALL}`, { credential: harald.identity.credential, expect: 200 });
  await api('POST', `/games/${finished}/actions${ALL}`, {
    credential: harald.identity.credential,
    data: { requestId: crypto.randomUUID(), expectedRevision: started.revision, action: { type: 'resign' } },
    expect: 200,
  });
  const fischer = await game(api, harald, arne, 'chess960');
  await game(api, harald, ingrid); // so that Harald may seat Ingrid at a table
  const table = await api('POST', `/games${ALL}`, {
    credential: harald.identity.credential,
    data: { type: 'yatzy', mode: 'free', friendPlayerIds: [arne.identity.playerId, ingrid.identity.playerId], requestId: crypto.randomUUID() },
    expect: 201,
  });

  await openLobby(tablet);
  await openLobby(arne.page);
  await arne.page.evaluate(() => localStorage.setItem('friendlygames.localChess', '{"kept":"a game on one device"}'));

  // Only the player's own details offer it.
  await arne.page.getByRole('group', { name: 'Play with' }).getByRole('button', { name: `Details about ${harald.name}` }).click();
  await expect(arne.page.getByRole('dialog', { name: harald.name })).toBeVisible();
  await expect(arne.page.getByRole('dialog')).not.toContainText('Delete profile');
  await arne.page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  const mine = arne.page.getByRole('button', { name: `Your details, ${arne.name}` });
  let dialog: Locator;
  if (keyboard) {
    // With the keyboard only.
    await mine.focus();
    await arne.page.keyboard.press('Enter');
    await expect(arne.page.getByRole('dialog', { name: arne.name }).getByRole('button', { name: 'Close' })).toBeFocused();
    await expect(arne.page.getByRole('button', { name: 'Delete profile…' })).toBeVisible(); // offered once the email is read
    await arne.page.keyboard.press('Tab');
    await expect(arne.page.getByRole('button', { name: 'Delete profile…' })).toBeFocused();
    await arne.page.keyboard.press('Enter');
    dialog = arne.page.getByRole('dialog', { name: `Delete your profile, ${arne.name}?` });
    await expect(field(dialog)).toBeVisible();
    // Focus is on the question: Enter and Space do nothing.
    await expect(dialog.getByRole('heading', { name: `Delete your profile, ${arne.name}?` })).toBeFocused();
    await arne.page.keyboard.press('Enter');
    await arne.page.keyboard.press('Space');
  } else {
    await arne.page.setViewportSize({ width: 320, height: 700 });
    dialog = await askToDelete(arne.page, arne.name);
    await fits(arne.page);
    expect(await arne.page.locator('.details-card').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }

  // What will happen, by name.
  await expect(dialog).toContainText('This can’t be undone.');
  await expect(dialog).toContainText(`You resign your Fischer Random game with ${harald.name}: ${harald.name} wins by resignation.`);
  await expect(dialog).toContainText(`You resign from the Yatzy table with ${harald.name} and ${ingrid.name}: they play on without you`);
  await expect(dialog).toContainText('The 1 finished game you share stays with the other players');
  await expect(dialog).toContainText('In your place they see “Deleted player”');
  await expect(dialog).toContainText('Your sign-in on all 2 devices.');

  // Empty, wrong, then right. Enter in the field is never the button.
  await expect(field(dialog)).toHaveValue('');
  await expect(destroy(dialog)).toBeDisabled();
  if (keyboard) {
    await arne.page.keyboard.press('Tab');
    await expect(field(dialog)).toBeFocused();
    await arne.page.keyboard.type(harald.email);
    await arne.page.keyboard.press('Enter');
    await expect(destroy(dialog)).toBeDisabled();
    await arne.page.keyboard.press('Control+A');
    await arne.page.keyboard.type(arne.email.toUpperCase());
    await arne.page.keyboard.press('Enter');
    await expect(destroy(dialog)).toBeEnabled();
    // Nothing was sent by any of that.
    expect((await api('GET', '/me', { credential: arne.identity.credential, expect: 200 })).player.email).toBe(arne.email);
    await arne.page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Keep my profile' })).toBeFocused();
    await arne.page.keyboard.press('Tab');
    await expect(destroy(dialog)).toBeFocused();
    await arne.page.keyboard.press('Enter');
  } else {
    await field(dialog).fill(harald.email);
    await expect(destroy(dialog)).toBeDisabled();
    await field(dialog).fill(` ${arne.email} `);
    await destroy(dialog).tap();
  }

  // Signed out here, told so, and back at the start. Account data is gone; the one-device save is not.
  await expect(arne.page.getByRole('heading', { name: 'Welcome to the park' })).toBeVisible();
  await expect(arne.page.getByRole('status')).toContainText('Your profile is deleted and this browser is signed out.');
  expect(await stored(arne.page, 'friendlygames.identity')).toBeNull();
  expect(await stored(arne.page, 'friendlygames.profileDeletion')).toBeNull();
  expect(await stored(arne.page, 'friendlygames.localChess')).toBe('{"kept":"a game on one device"}');
  expect(JSON.stringify(await arne.page.evaluate(() => ({ ...localStorage, ...sessionStorage, href: location.href }))).toLowerCase()).not.toContain(arne.email);
  await api('GET', '/me', { credential: arne.identity.credential, expect: 401 });

  // An old link to a game does not open it: the start page asks who you are.
  await arne.page.goto(`/#/game/${fischer}`);
  await expect(arne.page.getByRole('heading', { name: 'Welcome to the park' })).toBeVisible();
  await expect(arne.page.getByText(harald.name)).toHaveCount(0);

  // The other device learns it the next time it asks the server anything.
  await tablet.reload();
  await expect(tablet.getByRole('heading', { name: 'We don’t recognise this browser any more' })).toBeVisible();
  await expect(tablet.getByText(/you were signed out, or the profile was deleted/)).toBeVisible();

  // Harald keeps all three, with nobody's old name in them.
  await openTable(harald.page, `/#/game/${fischer}`);
  await expect(harald.page.locator('main')).toContainText('Deleted player');
  await expect(harald.page.locator('main')).toContainText(/resign/i);
  await expect(harald.page.locator('main')).not.toContainText(arne.name);
  await openTable(harald.page, `/#/game/${finished}`);
  await expect(harald.page.locator('main')).toContainText('Deleted player');
  await expect(harald.page.locator('main')).not.toContainText(arne.name);
  await harald.page.goto(`/#/game/${table.game.id}`);
  await expect(harald.page.locator('main')).toContainText('Deleted player (seat 2)');
  await expect(harald.page.locator('main')).toContainText(ingrid.name);
  await expect(harald.page.locator('main')).not.toContainText(arne.name);
  const still = await api('GET', `/games/${table.game.id}${NEW}`, { credential: ingrid.identity.credential, expect: 200 });
  expect(still.game).toMatchObject({ status: 'active', yatzy: { resigned: ['p2'] } });
  await openLobby(harald.page);
  await expect(harald.page.locator('main')).toContainText('Deleted player');
  await expect(harald.page.locator('main')).not.toContainText(arne.name);
  await expect(harald.page.getByRole('group', { name: 'Play with' })).not.toContainText('Deleted player');

  // The same email again: a new player, asked for a name first, with no games.
  // (Not a reload: this test's browser context would put the old identity back, as no real browser does.)
  await arne.page.getByRole('link', { name: 'FriendlyGames', exact: true }).click();
  await arne.page.getByLabel('Your email').fill(arne.email);
  await arne.page.getByRole('button', { name: 'Continue' }).click();
  await expect(arne.page.getByText(/This email is new here, so you’ll get a new player/)).toBeVisible();
  const fresh = uniqueName('Arne');
  await arne.page.getByLabel('Your name').fill(fresh);
  await arne.page.getByRole('button', { name: 'Create my player' }).click();
  await expect(arne.page.getByRole('heading', { name: 'Chess history' })).toBeVisible();
  await expect(arne.page.getByText('Looking for your games…')).toBeHidden();
  await expect(arne.page.getByRole('status')).toHaveCount(0); // the farewell is not said to the newcomer
  await expect(arne.page.locator('main')).not.toContainText(harald.name);
  const newcomer = JSON.parse((await stored(arne.page, 'friendlygames.identity'))!);
  expect(newcomer.playerId).not.toBe(arne.identity.playerId);
  expect((await api('GET', `/games${NEW}`, { credential: newcomer.credential, expect: 200 })).games).toEqual([]);
  expect((await api('GET', `/history${NEW}`, { credential: newcomer.credential, expect: 200 })).history).toEqual([]);
});

test('leaving changes nothing; an impact that changed while deciding is shown and asked again; the server refuses a missing or wrong confirmation', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const arne = await player(api, openContext, 'arne', 'Arne', run);
  const harald = await player(api, openContext, 'harald', 'Harald', run);
  const shared = await game(api, arne, harald);
  const untouched = async () => {
    expect((await api('GET', '/me', { credential: arne.identity.credential, expect: 200 })).player.email).toBe(arne.email);
    expect((await api('GET', `/games/${shared}${NEW}`, { credential: harald.identity.credential, expect: 200 })).game.status).toBe('active');
  };

  await openLobby(arne.page);
  let dialog = await askToDelete(arne.page, arne.name);
  await field(dialog).fill(arne.email);
  await expect(destroy(dialog)).toBeEnabled();
  await dialog.getByRole('button', { name: 'Keep my profile' }).click();
  await expect(arne.page.getByRole('dialog')).toHaveCount(0);
  await untouched();
  // Escape is the same; asking again starts with an empty field.
  dialog = await askToDelete(arne.page, arne.name);
  await expect(field(dialog)).toHaveValue('');
  await field(dialog).fill(arne.email);
  await arne.page.keyboard.press('Escape');
  await expect(arne.page.getByRole('dialog')).toHaveCount(0);
  await untouched();

  // While Arne reads the explanation, Harald challenges him.
  dialog = await askToDelete(arne.page, arne.name);
  await expect(dialog).not.toContainText('challenge you were invited to');
  await api('POST', `/challenges${NEW}`, { credential: harald.identity.credential, data: { requestId: crypto.randomUUID(), type: 'chess960', friendPlayerId: arne.identity.playerId }, expect: 201 });
  await field(dialog).fill(arne.email);
  await destroy(dialog).click();
  await expect(dialog.getByRole('alert')).toContainText('Nothing was deleted: what deleting your profile would do changed while you were deciding.');
  await expect(dialog).toContainText(`The Fischer Random challenge you were invited to is declined, which ends it for everyone. ${harald.name} is told.`);
  await expect(field(dialog)).toHaveValue('');
  await expect(destroy(dialog)).toBeDisabled();
  await untouched();
  expect(await stored(arne.page, 'friendlygames.profileDeletion')).toBeNull();

  // The server makes the same demand of anyone who skips the page: no email or the wrong one deletes nothing.
  const preview = await api('GET', `/profile/deletion${NEW}`, { credential: arne.identity.credential, expect: 200 });
  const request = { requestId: crypto.randomUUID(), impactToken: preview.deletion.impactToken };
  await api('POST', `/profile/deletion${NEW}`, { credential: arne.identity.credential, data: request, expect: 422 });
  await api('POST', `/profile/deletion${NEW}`, { credential: arne.identity.credential, data: { ...request, email: harald.email }, expect: 422 });
  await untouched();

  await dialog.getByRole('button', { name: 'Keep my profile' }).click();
  await untouched();
});

test('a lost answer: could not be confirmed; the same request is asked about again, and never sent as a new one', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const posts: string[] = [];
  /** Deletion requests from this page get no answer: `reach` says whether the server ever saw them. */
  const loseAnswers = (page: Page, reach: boolean) =>
    page.route('**/profile/deletion*', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts.push(route.request().postDataJSON().requestId);
      if (reach) await route.fetch().catch(() => null);
      await route.abort('connectionreset');
    });
  const send = async (who: Player) => {
    await openLobby(who.page);
    const dialog = await askToDelete(who.page, who.name);
    await field(dialog).fill(who.email);
    await destroy(dialog).click();
    await expect(dialog.getByRole('alert')).toContainText('Couldn’t confirm whether your profile was deleted', { timeout: 30_000 });
    await expect(dialog.getByRole('alert')).toContainText('Trying again is safe');
    // Only the request's ID is kept, never the email.
    const kept = await stored(who.page, 'friendlygames.profileDeletion');
    expect(JSON.parse(kept!)).toEqual({ playerId: who.identity.playerId, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(JSON.stringify(await who.page.evaluate(() => ({ ...localStorage, ...sessionStorage, href: location.href })))).not.toContain(who.email);
    return dialog;
  };

  // 1. The deletion went through and its answer was lost. "Try again" is told it was done.
  const arne = await player(api, openContext, 'arne', 'Arne', run);
  const harald = await player(api, openContext, 'harald', 'Harald', run);
  const shared = await game(api, arne, harald);
  await loseAnswers(arne.page, true);
  const dialog = await send(arne);
  await api('GET', '/me', { credential: arne.identity.credential, expect: 401 }); // it did happen
  await arne.page.unroute('**/profile/deletion*');
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(arne.page.getByRole('heading', { name: 'Welcome to the park' })).toBeVisible();
  await expect(arne.page.getByRole('status')).toContainText('Your profile is deleted and this browser is signed out.');
  expect(await stored(arne.page, 'friendlygames.identity')).toBeNull();
  expect(new Set(posts).size).toBe(1); // every attempt was the same request
  // Resigned once, not once per attempt.
  const after = await api('GET', `/games/${shared}${NEW}`, { credential: harald.identity.credential, expect: 200 });
  expect(after.game).toMatchObject({ status: 'finished', termination: 'resignation', result: 'black' });

  // 2. The same, but the page is reloaded instead: the site asks on opening, by the request's ID alone.
  posts.length = 0;
  const ingrid = await player(api, openContext, 'ingrid', 'Ingrid', run);
  await loseAnswers(ingrid.page, true);
  await send(ingrid);
  await ingrid.page.unroute('**/profile/deletion*');
  const asked = ingrid.page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/profile/deletion'));
  await ingrid.page.reload();
  const question = (await asked).postDataJSON();
  expect(question).toEqual({ requestId: posts[0] }); // no email, no confirmation: it cannot delete
  await expect(ingrid.page.getByRole('heading', { name: 'Welcome to the park' })).toBeVisible();
  await expect(ingrid.page.getByRole('status')).toContainText('Your profile is deleted and this browser is signed out.');
  await expect(ingrid.page.getByLabel('Your email')).toHaveValue('');

  // 3. The request never arrived: on opening, the site learns the profile is there and says nothing changed.
  const william = await player(api, openContext, 'william', 'William', run);
  await loseAnswers(william.page, false);
  await send(william);
  await william.page.unroute('**/profile/deletion*');
  await william.page.reload();
  await expect(william.page.getByText('Your profile was not deleted: the request never went through, and nothing changed.')).toBeVisible();
  await expect(william.page.getByRole('button', { name: `Your details, ${william.name}` })).toBeVisible();
  expect(await stored(william.page, 'friendlygames.profileDeletion')).toBeNull();
  expect((await api('GET', '/me', { credential: william.identity.credential, expect: 200 })).player.email).toBe(william.email);
});
