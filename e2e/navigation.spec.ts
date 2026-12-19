// The shorter views together (#160): going between Your games, its three views, a chess table and
// a Yatzy table by keyboard and by Back and Forward, on desktop and at 320 px. Throwaway players
// against the real backend. What must not happen is checked on the server: going somewhere never
// answers a challenge or resigns a game.
import type { BrowserContext, Page } from '@playwright/test';
import { expect, lobbyLoaded, lobbyTab, openLobby, openTable, test, uniqueName } from './fixtures';

const Q = '?types=chess,chess960,yatzy&contract=3';
type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Player {
  name: string;
  id: string;
  credential: string;
}

async function player(api: Api, base: string, run: string, name = uniqueName(base)): Promise<Player> {
  const entered = await api('POST', '/players', { data: { email: `${base.toLowerCase()}-${run}@example.test`, displayName: name }, expect: 201 });
  return { name, id: entered.player.id, credential: entered.deviceCredential };
}
const signedIn = async (context: BrowserContext, who: Player) => {
  await context.addInitScript((saved) => localStorage.getItem('friendlygames.identity') ?? localStorage.setItem('friendlygames.identity', JSON.stringify(saved)), { playerId: who.id, displayName: who.name, credential: who.credential });
  return context.newPage();
};
const challenge = async (api: Api, from: Player, data: object) => (await api('POST', `/challenges${Q}`, { credential: from.credential, data: { requestId: crypto.randomUUID(), ...data }, expect: 201 })).challenge;
const accept = async (api: Api, who: Player, id: string) => (await api('POST', `/challenges/${id}/accept${Q}`, { credential: who.credential, expect: 200 })).game;
const gameOf = async (api: Api, who: Player, id: string) => (await api('GET', `/games/${id}${Q}`, { credential: who.credential, expect: 200 })).game;
async function act(api: Api, who: Player, id: string, action: object) {
  const game = await gameOf(api, who, id);
  await api('POST', `/games/${id}/actions${Q}`, { credential: who.credential, data: { requestId: crypto.randomUUID(), expectedRevision: game.revision, action }, expect: 200 });
}

/** What a page must be at any width: no sideways scrolling, and nothing that scrolls inside it. */
async function noTraps(page: Page) {
  const found = await page.evaluate(() => {
    const seen = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && !el.closest('[hidden]');
    };
    const inner = [...document.querySelectorAll('body *')].filter(seen).filter((el) => {
      const style = getComputedStyle(el);
      return (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1) || (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1);
    });
    return { wide: document.documentElement.scrollWidth - window.innerWidth, inner: inner.map((el) => `${el.tagName.toLowerCase()}.${el.className}`) };
  });
  expect(found.wide).toBeLessThanOrEqual(0);
  expect(found.inner).toEqual([]);
}
const mainHasFocus = (page: Page) => expect(page.getByRole('main')).toBeFocused();
const openByKeyboard = async (page: Page, name: RegExp) => {
  const summary = page.locator('details.disclosure > summary').filter({ hasText: name });
  await summary.focus();
  // Moves is already open on a wide screen: Enter would close it.
  if ((await summary.locator('..').getAttribute('open')) === null) await page.keyboard.press('Enter');
  await expect(summary.locator('..')).toHaveAttribute('open', '');
};

for (const size of ['as the project', '320 px'] as const) {
  test(`${size}: lists, a chess table and a Yatzy table by keyboard, Back and Forward, with nothing answered on the way`, async ({ openContext, api }, testInfo) => {
    test.slow();
    const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
    const LONG = `${'W'.repeat(27)}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`; // 40 characters, the limit
    const arne = await player(api, 'Arne', run);
    const harald = await player(api, 'Harald', run, LONG);
    const ingrid = await player(api, 'Ingrid', run);
    for (const guest of [harald, ingrid]) {
      const { invitation } = await api('POST', '/friend-invitations', { credential: arne.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
      await api('POST', '/friend-invitations/accept', { credential: guest.credential, data: { token: invitation.token }, expect: 200 });
    }
    // Waiting: a chess game where Arne has moved. Needs you: a Yatzy table on Arne's turn and a
    // challenge from Ingrid to answer.
    const chess = await accept(api, harald, (await challenge(api, arne, { type: 'chess', friendPlayerId: harald.id })).id);
    await act(api, arne, chess.id, { type: 'move', from: 'e2', to: 'e4' });
    const yatzyChallenge = await challenge(api, arne, { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] });
    await accept(api, harald, yatzyChallenge.id);
    const yatzy = await accept(api, ingrid, yatzyChallenge.id);
    await act(api, arne, yatzy.id, { type: 'throw', keep: [] });
    const incoming = await challenge(api, ingrid, { type: 'chess960', friendPlayerId: arne.id });

    const page = await signedIn(await openContext('arne'), arne);
    if (size === '320 px') await page.setViewportSize({ width: 320, height: 640 });
    const narrow = page.viewportSize()!.width < 960;
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openLobby(page);
    await expect(page).toHaveTitle('Your games · FriendlyGames');
    await noTraps(page);
    const home = page.url();

    // The three views are tabs: one stop for Tab, arrows between them, the count said in words.
    await lobbyTab(page, 'Needs you').focus();
    await expect(lobbyTab(page, 'Needs you')).toHaveAccessibleName(/2 games and challenges/);
    await page.keyboard.press('ArrowRight');
    await expect(lobbyTab(page, 'Waiting')).toBeFocused();
    await expect(lobbyTab(page, 'Waiting')).toHaveAttribute('aria-selected', 'true');
    await expect(lobbyTab(page, 'Needs you')).toHaveAttribute('tabindex', '-1');
    expect(page.url()).toBe(home);
    await page.keyboard.press('ArrowLeft');

    // A question that is open stays open, unanswered, while another view is looked at.
    const toAnswer = page.locator('.tabpanel:not([hidden])').getByRole('button', { name: 'Decline…' });
    await toAnswer.focus();
    await page.keyboard.press('Enter');
    const keep = page.getByRole('button', { name: 'Keep it' });
    await expect(keep).toBeVisible();
    await lobbyTab(page, 'Needs you').focus();
    await page.keyboard.press('ArrowRight');
    await expect(keep).toBeHidden();
    await noTraps(page);

    // From Waiting to the chess table by keyboard: a page of its own, focus on its content.
    const link = page.locator(`.tabpanel:not([hidden]) a.game-link[href="#/game/${chess.id}"]`);
    await link.focus();
    await page.keyboard.press('Enter');
    await openTable(page);
    await expect(page).toHaveTitle('Game table · FriendlyGames');
    await mainHasFocus(page);
    if (narrow) {
      // What is to press on a phone is tall enough to press, in the top bar too.
      for (const target of [page.getByRole('link', { name: 'FriendlyGames', exact: true }), page.getByRole('navigation', { name: 'Main' }).getByRole('link'), page.getByRole('button', { name: /^Your details/ }), page.getByRole('link', { name: '← Your games' })]) {
        expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    }
    await openByKeyboard(page, /^Moves/);
    await openByKeyboard(page, /^Game/);
    await noTraps(page);

    // Resign… asks first. Leaving with the question open is not an answer.
    const resign = page.getByRole('button', { name: 'Resign…' });
    await resign.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText(/^Resign this game\?/)).toBeVisible();
    await page.goBack();
    await lobbyLoaded(page);
    await expect(page).toHaveTitle('Your games · FriendlyGames');
    await mainHasFocus(page);
    expect((await gameOf(api, arne, chess.id)).status).toBe('active');

    // Back shows the view the table was opened from, and the question left open in the other one.
    await expect(lobbyTab(page, 'Waiting')).toHaveAttribute('aria-selected', 'true');
    await page.goForward();
    await openTable(page);
    await mainHasFocus(page);
    await expect(page.getByRole('button', { name: 'Resign…' })).toBeHidden(); // the section is closed again, nothing was carried over
    expect((await gameOf(api, arne, chess.id)).status).toBe('active');
    await page.goBack();
    await lobbyLoaded(page);
    await lobbyTab(page, 'Waiting').focus();
    await page.keyboard.press('Home');
    await expect(lobbyTab(page, 'Needs you')).toHaveAttribute('aria-selected', 'true');
    expect((await api('GET', `/challenges${Q}`, { credential: arne.credential, expect: 200 })).incoming.map((c: { id: string }) => c.id)).toContain(incoming.id);

    // The Yatzy table from its address, as a link or a bookmark opens it.
    await openTable(page, `/#/game/${yatzy.id}`);
    await expect(page).toHaveTitle('Game table · FriendlyGames');
    await openByKeyboard(page, /^Table/);
    await openByKeyboard(page, /^How this Yatzy works/);
    await noTraps(page);
    expect(await page.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => getComputedStyle(el).animationName !== 'none' && el.getBoundingClientRect().width > 0).length)).toBe(0);
    expect((await gameOf(api, arne, yatzy.id)).yatzy.turn.throws).toBe(1);

    // Opening the app again starts at Needs you, whatever was looked at last.
    await page.goto('about:blank');
    await openLobby(page);
    await expect(lobbyTab(page, 'Needs you')).toHaveAttribute('aria-selected', 'true');
  });
}
