// Shared fixtures for the shared-play journeys.
//
// - `openContext` makes browser contexts with the project's device settings and always closes
//   them, even when an assertion fails part-way.
// - Every game-api call is recorded as "<who> <METHOD> <path> <status> <ms>", with IDs and
//   tokens masked. No headers, bodies, query strings or emails: those carry device credentials
//   and invitation tokens. The log is printed when a test fails, or always with
//   E2E_API_TIMINGS=1 (used to measure the API while investigating #21).
// - `api` makes setup calls straight to the API and fails at once, with the call that failed,
//   if the server does not answer as expected.
import { test as base, expect as baseExpect, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test';

export const API_URL = process.env.FG_API_URL ?? 'http://localhost:56321/functions/v1/game-api';

/**
 * A player name no other test, worker or run uses (names are unique, #76): `<base>-<12 hex>`,
 * well within the 40-character limit. Assert on the returned name, never on the base.
 */
export const uniqueName = (base: string): string => `${base}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;

/** "/games/<uuid>/actions" → "/games/:id/actions"; tokens and credentials become ":secret". */
export function operation(url: string): string {
  const path = new URL(url).pathname.replace(/^.*\/game-api/, '') || '/';
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/[A-Za-z0-9_-]{43}/g, ':secret');
}

function recordApiCalls(page: Page, who: string, log: string[]) {
  const started = new Map<object, number>();
  const t0 = Date.now();
  const at = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`;
  page.on('request', (request) => {
    if (request.url().includes('/game-api/')) started.set(request, Date.now());
  });
  page.on('requestfinished', async (request) => {
    const start = started.get(request);
    if (start === undefined) return;
    // The page or context may close first (end of test): then there is nothing to record.
    const status = await request.response().then(
      (response) => response?.status() ?? 0,
      () => null,
    );
    if (status === null) return;
    log.push(`${at()} ${who} ${request.method()} ${operation(request.url())} ${status} ${Date.now() - start}ms`);
  });
  page.on('requestfailed', (request) => {
    const start = started.get(request);
    if (start === undefined) return;
    log.push(`${at()} ${who} ${request.method()} ${operation(request.url())} FAILED(${request.failure()?.errorText}) ${Date.now() - start}ms`);
  });
  page.on('pageerror', (error) => log.push(`${at()} ${who} page error: ${error.name}`));
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Fixtures {
  /** Base URL for setup calls; overridable so the leak regression test can use a dead port. */
  apiBaseUrl: string;
  apiLog: string[];
  openContext: (who: string, identity?: { playerId: string; displayName: string; credential: string }) => Promise<BrowserContext>;
  api: (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<Json>;
}

export const test = base.extend<Fixtures>({
  apiLog: async ({}, use, testInfo) => {
    const log: string[] = [];
    await use(log);
    if (process.env.E2E_API_TIMINGS) {
      for (const line of log) console.log(`[api-timing] ${testInfo.project.name} ${line}`);
    }
    if (testInfo.status !== testInfo.expectedStatus && log.length > 0) {
      console.log(`[api] ${testInfo.project.name} › ${testInfo.title}\n  ${log.join('\n  ')}`);
    }
  },

  openContext: async ({ browser, apiLog }, use, testInfo) => {
    const contexts: BrowserContext[] = [];
    const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL } = testInfo.project.use;
    await use(async (who, identity) => {
      const context = await browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL });
      contexts.push(context);
      if (identity) {
        await context.addInitScript((id) => localStorage.setItem('friendlygames.identity', JSON.stringify(id)), identity);
      }
      let pages = 0;
      context.on('page', (page) => recordApiCalls(page, pages++ === 0 ? who : `${who}#${pages}`, apiLog));
      return context;
    });
    await Promise.all(contexts.map((context) => context.close()));
  },

  apiBaseUrl: [API_URL, { option: true }],

  api: async ({ request, apiLog, apiBaseUrl }, use) => {
    await use(async (method, path, { credential, data, expect: expected } = {}) => {
      const started = Date.now();
      const op = `${method} ${operation(`${apiBaseUrl}${path}`)}`;
      let response;
      try {
        response = await (request as APIRequestContext).fetch(`${apiBaseUrl}${path}`, {
          method,
          headers: credential ? { 'X-Device-Credential': credential } : {},
          data,
        });
      } catch {
        // Playwright's transport errors include the request headers (the device credential) and
        // body (invitation tokens, emails). Replace them with the operation alone.
        apiLog.push(`setup ${op} TRANSPORT-ERROR ${Date.now() - started}ms`);
        throw new Error(`Setup call ${op} could not reach the API (transport error; details withheld)`);
      }
      apiLog.push(`setup ${op} ${response.status()} ${Date.now() - started}ms`);
      const ok = expected === undefined ? response.ok() : response.status() === expected;
      if (!ok) throw new Error(`Setup call ${op} answered ${response.status()}`);
      return (await response.json()) as Json;
    });
  },
});

/**
 * Time allowed for a page to load its data from the server (measured for #21, local stack,
 * full suite on desktop + phone: table load median 0.6 s, p95 1.8 s, max 2.7 s over 60 loads;
 * single API calls up to 7.9 s when the edge runtime boots a worker after idling or after
 * retiring one at its CPU limit). Worst call plus page load is about 10 s; 15 s leaves margin.
 * Only waits that need a fresh server load use it; everything else keeps the 5 s default.
 */
export const LOAD_BUDGET = 15_000;

/**
 * Assertions for the shared-play journeys. Every step there waits on the real server (a save, a
 * poll, a load), and any single server call can take up to the measured 7.9 s, so all of them get
 * LOAD_BUDGET instead of Playwright's 5 s default. Local-play journeys keep the default.
 */
export const expect = baseExpect.configure({ timeout: LOAD_BUDGET });

/**
 * Navigate (optional) and wait until the table has loaded its game from the server, i.e. its
 * status line is shown. Logs the measured time with E2E_API_TIMINGS=1.
 */
export async function openTable(page: Page, url?: string, budget = Number(process.env.E2E_LOAD_BUDGET ?? LOAD_BUDGET)) {
  const started = Date.now();
  if (url) await page.goto(url);
  await expect(page.getByRole('status')).toBeVisible({ timeout: budget });
  if (process.env.E2E_API_TIMINGS) console.log(`[load-timing] ${Date.now() - started}ms`);
}

/** Navigate to the lobby and wait until its games and history have loaded from the server. */
export async function openLobby(page: Page, budget = Number(process.env.E2E_LOAD_BUDGET ?? LOAD_BUDGET)) {
  const started = Date.now();
  await page.goto('/');
  await lobbyLoaded(page, budget);
  if (process.env.E2E_API_TIMINGS) console.log(`[load-timing] lobby ${Date.now() - started}ms`);
}

// ---------- starting games (#134) ----------
//
// The site starts games through challenges. Setup calls that need a game from before challenges
// (one that waits for a friend to join through `#/join/<token>`) still make it through the
// API as an older site would: with no contract level.

type ApiCall = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<Json>;
const AS_NEW_SITE = '?types=chess,chess960,yatzy&contract=2';

/** The guest's answer to a challenge link opened in `page`: Accept, then the table loads. */
export async function acceptOnPage(page: Page) {
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await openTable(page);
}

/** A guest accepts a challenge link through the API; answers the game that starts. */
export async function acceptLink(api: ApiCall, credential: string, link: string): Promise<Json> {
  const token = link.split('/challenge/')[1];
  const { game } = await api('POST', `/challenges/link/accept${AS_NEW_SITE}`, { credential, data: { token }, expect: 200 });
  return game;
}

/** The host's page, in the lobby, goes to the one game in progress once the lobby has learnt of it. */
export async function openOnlyGame(page: Page) {
  const games = ongoingGames(page);
  // The lobby looks again every 15 s while visible.
  await expect(games).toHaveCount(1, { timeout: 30_000 });
  await showGame(page, games);
  await games.click();
  await openTable(page);
}

// ---------- Your games as three views (#156) ----------

export const LOBBY_TABS = ['Needs you', 'Waiting', 'Finished'] as const;

/** Games, challenges and finished games have all loaded: every view's count is a number (#156). */
export async function lobbyLoaded(page: Page, budget = Number(process.env.E2E_LOAD_BUDGET ?? LOAD_BUDGET)) {
  for (const name of LOBBY_TABS) await expect(lobbyTab(page, name)).toHaveAccessibleName(/, \d+ games?( (or|and) challenges?)?$/, { timeout: budget });
}

/** The link to one game in progress, in whichever view it is. */
export const ongoingGame = (page: Page, gameId: string) => page.locator(`.tabpanel .game-links a.game-link[href="#/game/${gameId}"]`);
export type LobbyTabName = (typeof LOBBY_TABS)[number];

export const lobbyTab = (page: Page, name: LobbyTabName) => page.getByRole('tab', { name: new RegExp(`^${name}`) });

/** Shows one of the three views. The other two stay in the page, hidden, so only this one can be used. */
export async function showTab(page: Page, name: LobbyTabName) {
  await ensureLists(page);
  await lobbyTab(page, name).click();
  await expect(lobbyTab(page, name)).toHaveAttribute('aria-selected', 'true');
}

/** Games on the player's turn (Needs you) and games waiting for someone else (Waiting). */
export const yourTurn = (page: Page) => page.getByRole('list', { name: 'Games where it is your turn' });
export const theirTurn = (page: Page) => page.getByRole('list', { name: 'Games waiting for someone else' });

/**
 * Every game in progress, whichever of the two views it is in, shown or not: for checks that a
 * game is listed at all, and exactly once. To use one, show its view first with `showGame`.
 */
export const ongoingGames = (page: Page) => page.locator('.tabpanel .game-links a.game-link');

/** Shows the view that lists this game, so it can be seen and used. */
export async function showGame(page: Page, link: Locator) {
  await ensureLists(page);
  const tabId = await link.locator('xpath=ancestor::*[@role="tabpanel"]').getAttribute('aria-labelledby');
  await page.locator(`#${tabId}`).click();
  await expect(link).toBeVisible();
}

/** A friend's row under Finished, opened: its tally is on the row, its games inside. */
export async function finishedWith(page: Page, title: string) {
  await showTab(page, 'Finished');
  const row = page.locator('details.finished-friend').filter({ has: page.locator('.finished-friend-name', { hasText: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
  await expect(row).toHaveCount(1);
  if (!(await row.evaluate((el) => (el as HTMLDetailsElement).open))) await row.locator('summary').click();
  return row;
}

/** Start a game opens in place of the lists (#157). Opens it, loaded, unless it is already open. */
export async function startGame(page: Page, { undo = 'off' }: { undo?: 'off' | 'as offered' } = {}) {
  const heading = page.getByRole('heading', { name: 'Start a game' });
  if (!(await heading.isVisible())) {
    await ensureLists(page);
    await page.getByRole('button', { name: 'Start a game', exact: true }).click();
  }
  await expect(heading).toBeVisible();
  await expect(page.getByText('Looking for people you can play with…')).toHaveCount(0);
  // Undo before sending (#191) is on unless turned off, and holds every chess move for five
  // seconds. The journeys written before it are about other things and play with moves sent
  // at once, as they always did: they turn it off here. e2e/undo-before-sending.spec.ts plays
  // with it as offered. The form asks the backend what it offers when it opens; the choice
  // appears once that is answered.
  // Only where the form itself is shown with a chess game chosen: a start that is still
  // unanswered is read back instead, and Yatzy and Word duel have no such choice.
  const chess = page.getByRole('radio', { name: 'Chess', exact: true });
  if (undo === 'off' && (await chess.count()) > 0 && (await chess.isChecked())) {
    const choice = page.getByRole('checkbox', { name: 'Undo before sending' });
    await expect(choice).toBeVisible();
    await choice.uncheck();
  }
}

/** Invite a friend, the same way. */
export async function inviteFriend(page: Page) {
  const heading = page.getByRole('heading', { name: 'Invite a friend' });
  if (!(await heading.isVisible())) {
    await ensureLists(page);
    await page.getByRole('button', { name: 'Invite a friend', exact: true }).click();
  }
  await expect(heading).toBeVisible();
}

/** The lists, also when Start a game or Invite a friend is open in their place. */
export async function ensureLists(page: Page) {
  const back = page.getByRole('button', { name: 'Your games', exact: true });
  if (await back.isVisible()) await back.click();
}

/** From Start a game or Invite a friend back to the lists. */
export async function backToLists(page: Page) {
  await page.getByRole('button', { name: 'Your games', exact: true }).click();
  await expect(page.getByRole('tablist')).toBeVisible();
}

/**
 * A named section of a table (#158, #159): Moves, Game, About Fischer Random; Table and How this
 * Yatzy works on a Yatzy table. Opens it unless
 * it is open; a table without that section (Yatzy, or a state with nothing to manage) is left alone.
 */
export async function openSection(page: Page, name: 'Moves' | 'Game' | 'About Fischer Random' | 'Table' | 'How this Yatzy works') {
  const section = page.locator('details.disclosure').filter({ has: page.getByRole('heading', { name: new RegExp(`^${name}`) }) });
  // Game and the Fischer Random note are not on every table, so a table without one is left as it
  // is. The others are always there for whoever opens them: wait for one that has not drawn yet,
  // so a slow table is never mistaken for a table without the section.
  if (name === 'Game' || name === 'About Fischer Random') {
    if ((await section.count()) === 0) return;
  } else {
    await expect(section).toBeVisible();
  }
  if ((await section.getAttribute('open')) === null) await section.locator('summary').click();
  await expect(section).toHaveAttribute('open', '');
}
