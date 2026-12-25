// Undo before sending (#191), two players in independent browsers against the real backend.
//
// The point of every journey is what the server has, and when: nothing while a move waits,
// nothing after Undo or after leaving, and exactly one move after the five seconds or Send now.
// The other player's own read of the game is the witness throughout. Throwaway players only.
import type { Page } from '@playwright/test';
import { planCastle } from './chess960Setup';
import { expect, LOAD_BUDGET, openLobby, openSection, openTable, startGame, test, uniqueName } from './fixtures';

const SITE = '?types=chess,chess960,yatzy,wordduel&contract=3';
const HOLD_MS = 5_000;
const SYNC = { timeout: LOAD_BUDGET };

type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Player {
  name: string;
  identity: { playerId: string; displayName: string; credential: string };
}

const square = (page: Page, name: string) => page.locator(`[data-square="${name}"]`);
const holdBar = (page: Page) => page.getByRole('group', { name: /is not sent yet$/ });
const unsent = (page: Page) => page.locator('.unsent-move');
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function enter(api: Api, base: string, run: string): Promise<Player> {
  const displayName = uniqueName(base);
  const entered = await api('POST', '/players', { data: { email: `${base.toLowerCase()}-${run}@example.test`, displayName }, expect: 201 });
  return { name: displayName, identity: { playerId: entered.player.id, displayName, credential: entered.deviceCredential } };
}
async function friends(api: Api, a: Player, b: Player) {
  const link = await api('POST', '/friend-invitations', { credential: a.identity.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
  await api('POST', '/friend-invitations/accept', { credential: b.identity.credential, data: { token: link.invitation.token }, expect: 200 });
}
/** A started game between two friends, made through the API with the setting as given. White is the host. */
async function table(api: Api, host: Player, guest: Player, type: 'chess' | 'chess960', moveGrace?: boolean) {
  const made = await api('POST', `/challenges${SITE}`, {
    credential: host.identity.credential,
    data: { requestId: crypto.randomUUID(), type, friendPlayerId: guest.identity.playerId, ...(moveGrace === undefined ? {} : { moveGrace }) },
    expect: 201,
  });
  return (await api('POST', `/challenges/${made.challenge.id}/accept${SITE}`, { credential: guest.identity.credential, expect: 200 })).game;
}
const read = async (api: Api, who: Player, gameId: string) => (await api('GET', `/games/${gameId}${SITE}`, { credential: who.identity.credential, expect: 200 })).game;
/** One action straight through the API, as the other player's own site would send it. */
async function act(api: Api, who: Player, gameId: string, action: object) {
  const now = await read(api, who, gameId);
  return (await api('POST', `/games/${gameId}/actions${SITE}`, { credential: who.identity.credential, data: { requestId: crypto.randomUUID(), expectedRevision: now.revision, action }, expect: 200 })).game;
}
/** Moves played alternately through the API, White first, e.g. "e2e4". */
async function playOut(api: Api, white: Player, black: Player, gameId: string, moves: string[]) {
  for (const [i, uci] of moves.entries()) {
    await act(api, i % 2 === 0 ? white : black, gameId, { type: 'move', from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) });
  }
}
/** Every move or resignation this page sends, as it is sent. */
function sent(page: Page): string[] {
  const actions: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/games\/[^/]+\/actions/.test(new URL(request.url()).pathname)) actions.push(request.postData() ?? '');
  });
  return actions;
}
/** The other player keeps reading the game for a while and never sees more moves than `count`. */
async function staysAt(api: Api, witness: Player, gameId: string, count: number, forMs: number) {
  const until = Date.now() + forMs;
  while (Date.now() < until) {
    expect((await read(api, witness, gameId)).moveCount).toBe(count);
    await pause(500);
  }
}

test('the default: chosen in the start form, shown before accepting; a move waits five seconds, Undo sends nothing, the deadline and Send now send exactly one', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const [arne, harald] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run)];
  await friends(api, arne, harald);
  const a = await (await openContext('arne', arne.identity)).newPage();
  const h = await (await openContext('harald', harald.identity)).newPage();
  const aSent = sent(a);

  // The start form offers the choice, on, and says what it means.
  await openLobby(a);
  await startGame(a, { undo: 'as offered' });
  const choice = a.getByRole('checkbox', { name: 'Undo before sending' });
  await expect(choice).toBeChecked();
  await expect(a.getByText(/Each move waits 5 seconds before it is sent.*Leaving or hiding the page in that time cancels the move/)).toBeVisible();
  await a.getByRole('radio', { name: harald.name }).check();
  await expect(a.getByText(`You play White and ${harald.name} plays Black. Moves wait 5 seconds before they are sent, with Undo. The game starts when ${harald.name} accepts your challenge.`)).toBeVisible();
  await a.getByRole('button', { name: 'Send challenge' }).click();
  await expect(a.getByText(new RegExp(`Challenge sent to ${harald.name}`))).toBeVisible();
  await expect(a.getByText(/didn’t confirm the Undo setting/)).toHaveCount(0);

  // Harald sees the choice before he accepts.
  await openLobby(h);
  const offered = h.locator('ul.challenges[aria-label="Challenges to answer"] > li');
  await expect(offered).toContainText(`${arne.name} challenges you to Chess`);
  await expect(offered).toContainText('Each move waits 5 seconds before it is sent, with Undo.');
  await offered.getByRole('button', { name: 'Accept' }).click();
  await openTable(h);
  const gameId = h.url().split('/game/')[1];
  expect((await read(api, harald, gameId)).moveGrace).toBe(true);

  // Arne's table says how this game is played.
  await openTable(a, `/#/game/${gameId}`);
  await openSection(a, 'Game');
  await expect(a.getByText(/In this game each move waits 5 seconds before it is sent, with Undo and Send now\. If you leave or hide the page in that time, the move is not sent/)).toBeVisible();

  // A move: on Arne's board at once, with the countdown under the board; nowhere else.
  await square(a, 'e2').click();
  await square(a, 'e4').click();
  await expect(holdBar(a)).toBeVisible();
  await expect(holdBar(a)).toContainText(/e4 · Sending in [45] seconds/);
  await expect(a.getByRole('status')).toHaveText('e4 is not sent yet. Undo or Send now.');
  await expect(square(a, 'e4')).toHaveAccessibleName('e4, white pawn, not sent yet');
  // Under the board, in the table, not floating: it covers nothing.
  expect(await holdBar(a).evaluate((bar) => bar.closest('.table') !== null && getComputedStyle(bar).position !== 'fixed' && getComputedStyle(bar).position !== 'sticky')).toBe(true);
  expect(aSent).toHaveLength(0);
  expect((await read(api, harald, gameId)).moveCount).toBe(0);
  await expect(square(h, 'e4')).toHaveAccessibleName('e4, empty');

  // Undo: the board is as confirmed, and nothing is ever sent for that move.
  await a.getByRole('button', { name: 'Undo' }).click();
  await expect(holdBar(a)).toHaveCount(0);
  await expect(square(a, 'e2')).toHaveAccessibleName('e2, white pawn');
  await expect(square(a, 'e2')).toBeFocused();
  await expect(a.getByRole('status')).toHaveText('Your move');
  await staysAt(api, harald, gameId, 0, HOLD_MS + 1_500);
  expect(aSent).toHaveLength(0);
  await expect(unsent(a)).toHaveCount(0);

  // Another move, left alone: nothing before the five seconds are up, exactly one after.
  await square(a, 'd2').click();
  await square(a, 'd4').click();
  await expect(holdBar(a)).toBeVisible();
  await staysAt(api, harald, gameId, 0, 3_000);
  expect(aSent).toHaveLength(0);
  await expect(holdBar(a)).toHaveCount(0, { timeout: HOLD_MS });
  await expect(a.getByRole('status')).toHaveText(`${harald.name}’s move`, SYNC);
  expect(aSent).toHaveLength(1);
  expect(JSON.parse(aSent[0]).action).toEqual({ type: 'move', from: 'd2', to: 'd4' });
  const afterDeadline = await read(api, harald, gameId);
  expect([afterDeadline.moveCount, afterDeadline.chess.moves]).toEqual([1, ['d2d4']]);
  // Harald sees only the move that was sent.
  await expect(square(h, 'd4')).toHaveAccessibleName('d4, white pawn', SYNC);
  await expect(square(h, 'e4')).toHaveAccessibleName('e4, empty');

  // Harald answers and sends at once with Send now: one move, immediately, and no Undo after.
  const hSent = sent(h);
  await square(h, 'd7').click();
  await square(h, 'd5').click();
  await expect(holdBar(h)).toBeVisible();
  await h.getByRole('button', { name: 'Send now' }).click();
  await expect(h.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await expect(h.getByRole('status')).toHaveText(`${arne.name}’s move`, SYNC);
  expect(hSent).toHaveLength(1);
  await pause(HOLD_MS + 1_000);
  expect(hSent).toHaveLength(1);
  expect((await read(api, arne, gameId)).chess.moves).toEqual(['d2d4', 'd7d5']);
  expect(aSent).toHaveLength(1);
});

test('turned off: said in the form, on the link before any sign-in and on the table; moves are sent at once; the rematch is played the same way', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const [arne, harald] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run)];
  const a = await (await openContext('arne', arne.identity)).newPage();
  const aSent = sent(a);

  await openLobby(a);
  await startGame(a, { undo: 'as offered' });
  await a.getByRole('radio', { name: 'Fischer Random (Chess960)' }).check();
  await a.getByRole('checkbox', { name: 'Undo before sending' }).uncheck();
  await expect(a.getByText(/Moves are sent the moment they are made\. There is no Undo\./)).toBeVisible();
  await a.getByLabel('Friend’s email').fill(`harald-${run}@example.test`);
  await a.getByRole('button', { name: 'Create challenge link' }).click();
  const link = await a.getByLabel('Invitation link', { exact: true }).first().inputValue();

  // Someone who is not signed in opens the link and sees how the game would be played.
  const visitor = await (await openContext('visitor')).newPage();
  await visitor.goto(link);
  await expect(visitor.getByRole('heading', { name: `${arne.name} challenges you to Fischer Random` })).toBeVisible(SYNC);
  await expect(visitor.getByText(/Moves are sent at once, without Undo\. The game starts only if you accept\./)).toBeVisible();

  // Harald accepts it; the game is "off" for both.
  const h = await (await openContext('harald', harald.identity)).newPage();
  await h.goto(link);
  await expect(h.getByText(/Moves are sent at once, without Undo\./)).toBeVisible(SYNC);
  await h.getByRole('button', { name: 'Accept', exact: true }).click();
  await openTable(h);
  const gameId = h.url().split('/game/')[1];
  const start = await read(api, arne, gameId);
  expect(start.moveGrace).toBe(false);

  await openTable(a, `/#/game/${gameId}`);
  await openSection(a, 'Game');
  await expect(a.getByText(/In this game moves are sent at once, without Undo\./)).toBeVisible();
  // Any pawn move is legal in every start. It is sent the moment it is made.
  await square(a, 'e2').click();
  await square(a, 'e4').click();
  await expect(a.getByRole('status')).toHaveText(`${harald.name}’s move`, SYNC);
  await expect(holdBar(a)).toHaveCount(0);
  expect(aSent).toHaveLength(1);
  expect((await read(api, harald, gameId)).moveCount).toBe(1);

  // Finished; Arne asks for a rematch from the page. It names no setting and is "off" all the same.
  await act(api, harald, gameId, { type: 'resign' });
  await expect(a.getByRole('button', { name: /^Play again/ })).toBeVisible(SYNC);
  await a.getByRole('button', { name: /^Play again/ }).click();
  const mine = a.getByRole('list', { name: 'Rematch' });
  await expect(mine).toContainText(`Your Fischer Random challenge to ${harald.name}`);
  await expect(mine).toContainText('Moves are sent at once, without Undo.');
  // A finished game's page looks for a rematch every 15 s: allow for one full interval and the answer.
  await expect(h.getByRole('list', { name: 'Rematch' })).toContainText('Moves are sent at once, without Undo.', { timeout: 30_000 });
  await h.getByRole('list', { name: 'Rematch' }).getByRole('button', { name: 'Accept' }).click();
  await expect(h.getByRole('status')).toHaveText('Your move', SYNC);
  const rematchId = h.url().split('/game/')[1];
  expect(rematchId).not.toBe(gameId);
  expect((await read(api, arne, rematchId)).moveGrace).toBe(false);
  // Harald is White now: his move is sent at once too.
  const hSent = sent(h);
  await square(h, 'e2').click();
  await square(h, 'e4').click();
  await expect(h.getByRole('status')).toHaveText(`${arne.name}’s move`, SYNC);
  await expect(holdBar(h)).toHaveCount(0);
  expect(hSent).toHaveLength(1);
});

test('leaving while a move waits: to another page, Back, a reload and a hidden page all send nothing; back at the game a notice names the move until it is dismissed', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const [arne, harald] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run)];
  await friends(api, arne, harald);
  const game = await table(api, arne, harald, 'chess', true);
  const a = await (await openContext('arne', arne.identity)).newPage();
  const aSent = sent(a);
  const hold = async (from: string, to: string) => {
    await square(a, from).click();
    await square(a, to).click();
    await expect(holdBar(a)).toBeVisible();
  };
  const notSent = async (name: string, why = 'because you left the page before it was sent.') => {
    await expect(unsent(a)).toHaveText(new RegExp(`^Your move ${name} was not sent ${why.replace('.', '\\.')} It is still your turn\\.`), SYNC);
    await expect(square(a, 'e2')).toHaveAccessibleName('e2, white pawn');
    expect(aSent).toHaveLength(0);
    expect((await read(api, harald, game.id)).moveCount).toBe(0);
  };

  // To Your games by the page's own link, and well past the five seconds.
  await openLobby(a);
  await openTable(a, `/#/game/${game.id}`);
  await hold('e2', 'e4');
  await a.getByRole('link', { name: '← Your games' }).click();
  await expect(a.getByRole('heading', { name: 'Your games' })).toBeVisible();
  await staysAt(api, harald, game.id, 0, HOLD_MS + 1_500);
  expect(aSent).toHaveLength(0);
  // Only the notice is kept in the tab: no move, no request, no credential.
  const kept = await a.evaluate(() => sessionStorage.getItem('friendlygames.unsentMove'));
  expect(Object.keys(JSON.parse(kept!).games[game.id]).sort()).toEqual(['at', 'name', 'reason', 'state']);
  expect(kept).not.toContain(arne.identity.credential);
  // Back at the game: said, with the fresh state behind "still your turn"; nothing is sent by returning.
  await openTable(a, `/#/game/${game.id}`);
  await notSent('e4');
  // It stays through a reload, until dismissed; then it is gone for good.
  await a.reload();
  await notSent('e4');
  await unsent(a).getByRole('button', { name: 'OK' }).click();
  await expect(unsent(a)).toHaveCount(0);
  await a.reload();
  await expect(a.getByRole('status')).toHaveText('Your move', SYNC);
  await expect(unsent(a)).toHaveCount(0);

  // Back and Forward in the browser.
  await hold('g1', 'f3');
  await a.goBack();
  await pause(HOLD_MS + 1_000);
  await a.goForward();
  await notSent('Nf3');
  await unsent(a).getByRole('button', { name: 'OK' }).click();

  // A reload while it waits.
  await hold('d2', 'd4');
  await a.reload();
  await notSent('d4');
  await pause(HOLD_MS);
  expect(aSent).toHaveLength(0);
  await unsent(a).getByRole('button', { name: 'OK' }).click();

  // The page hidden (another tab, a locked phone), then shown again: not sent then, nor on return.
  await hold('c2', 'c4');
  await a.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(holdBar(a)).toHaveCount(0);
  await pause(HOLD_MS + 1_000);
  await a.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await notSent('c4');
  await staysAt(api, harald, game.id, 0, 2_000);
  await unsent(a).getByRole('button', { name: 'OK' }).click();

  // After all that the game is untouched, and the move is the player's to make again.
  await hold('e2', 'e4');
  await a.getByRole('button', { name: 'Send now' }).click();
  await expect(a.getByRole('status')).toHaveText(`${harald.name}’s move`, SYNC);
  expect(aSent).toHaveLength(1);
  expect((await read(api, harald, game.id)).chess.moves).toEqual(['e2e4']);
});

test('the game changing while a move waits: the other player resigns, the move is given up at once with the reason, and nothing is sent', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const [arne, harald] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run)];
  await friends(api, arne, harald);
  const game = await table(api, arne, harald, 'chess');
  // Left out when the challenge was made: on.
  expect(game.moveGrace).toBe(true);
  const a = await (await openContext('arne', arne.identity)).newPage();
  const aSent = sent(a);
  await openTable(a, `/#/game/${game.id}`);
  // Seeing the page poll without anything new does not disturb the countdown.
  await square(a, 'e2').click();
  await square(a, 'e4').click();
  await expect(holdBar(a)).toBeVisible();
  await a.waitForResponse((response) => response.request().method() === 'GET' && response.url().includes(`/games/${game.id}`), { timeout: 4_500 });
  await a.getByRole('button', { name: 'Undo' }).click();

  await square(a, 'e2').click();
  await square(a, 'e4').click();
  await expect(holdBar(a)).toBeVisible();
  await act(api, harald, game.id, { type: 'resign' });
  // The page looks at the game every 4 s, and whenever its window gets focus. So that the
  // journey does not depend on where in those 4 s it happens to be, it is made to look now:
  // the move is given up at that look, well before the five seconds could have sent it.
  await a.evaluate(() => void window.dispatchEvent(new Event('focus')));
  await expect(unsent(a)).toHaveText(/^Your move e4 was not sent because the game changed before it was sent\. Here’s the latest position\.OK$/, { timeout: HOLD_MS });
  await expect(holdBar(a)).toHaveCount(0);
  await expect(a.getByRole('status')).toContainText(`${harald.name} resigned`);
  await expect(square(a, 'e2')).toHaveAccessibleName('e2, white pawn');
  await pause(HOLD_MS + 1_000);
  expect(aSent).toHaveLength(0);
  const over = await read(api, harald, game.id);
  expect([over.status, over.moveCount, over.termination]).toEqual(['finished', 0, 'resignation']);
});

test('special moves and the end: a Fischer Random castle, a promotion and a mating move are each held, can be undone, and are sent once as what they are; a lost answer is retried, not held again', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}`;
  const [arne, harald] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run)];
  await friends(api, arne, harald);
  const a = await (await openContext('arne', arne.identity)).newPage();
  const aSent = sent(a);
  await openLobby(a);

  // ---- Fischer Random: a castle through its own control ----
  const fischer = await table(api, arne, harald, 'chess960', true);
  const plan = planCastle(fischer.chess960.initialFen);
  await playOut(api, arne, harald, fischer.id, plan.moves.map((m) => `${m.from}${m.to}`));
  const castle = plan.castles[0];
  const label = `Castle ${castle.side}: king to ${castle.king.to}, rook to ${castle.rook.to}`;
  await openTable(a, `/#/game/${fischer.id}`);
  await square(a, castle.king.from).click();
  await a.getByRole('button', { name: label }).click();
  await expect(holdBar(a)).toContainText(castle.side === 'kingside' ? 'O-O ·' : 'O-O-O ·');
  await expect(square(a, castle.king.to)).toHaveAccessibleName(`${castle.king.to}, white king, not sent yet`);
  expect((await read(api, harald, fischer.id)).moveCount).toBe(plan.moves.length);
  // Undone: king and rook are back, the keyboard is on the king, and it can castle again.
  await a.getByRole('button', { name: 'Undo' }).click();
  await expect(square(a, castle.king.from)).toHaveAccessibleName(`${castle.king.from}, white king`);
  await expect(square(a, castle.king.from)).toBeFocused();
  await square(a, castle.king.from).click();
  await a.getByRole('button', { name: label }).click();
  await a.getByRole('button', { name: 'Send now' }).click();
  await expect(a.getByRole('status')).toHaveText(`${harald.name}’s move`, SYNC);
  const castled = await read(api, harald, fischer.id);
  expect(castled.chess960.moves).toHaveLength(plan.moves.length + 1);
  expect(castled.chess960.moves.at(-1)).toBe(castle.uci);
  expect(aSent.map((body) => JSON.parse(body).action)).toEqual([{ type: 'castle', side: castle.side }]);

  // ---- Chess: a promotion. The five seconds start when the piece is chosen. ----
  aSent.length = 0;
  const promo = await table(api, arne, harald, 'chess', true);
  await playOut(api, arne, harald, promo.id, ['e2e4', 'd7d5', 'e4d5', 'c7c6', 'd5c6', 'g8f6', 'c6b7', 'f6d5']);
  await openTable(a, `/#/game/${promo.id}`);
  await square(a, 'b7').click();
  await square(a, 'a8').click();
  const picker = a.getByRole('dialog', { name: 'Promote pawn to' });
  await expect(picker).toBeVisible();
  await pause(HOLD_MS + 500);
  // Choosing took longer than the hold: nothing was held, nothing sent.
  await expect(holdBar(a)).toHaveCount(0);
  expect(aSent).toHaveLength(0);
  await picker.getByRole('button', { name: /knight/i }).click();
  await expect(holdBar(a)).toContainText('bxa8=N ·');
  await expect(square(a, 'a8')).toHaveAccessibleName('a8, white knight, not sent yet');
  expect((await read(api, harald, promo.id)).moveCount).toBe(8);
  await a.getByRole('button', { name: 'Undo' }).click();
  await expect(square(a, 'b7')).toHaveAccessibleName('b7, white pawn');
  await expect(square(a, 'a8')).toHaveAccessibleName('a8, black rook');
  await square(a, 'b7').click();
  await square(a, 'a8').click();
  await picker.getByRole('button', { name: /queen/i }).click();
  await expect(holdBar(a)).toContainText('bxa8=Q ·');
  await staysAt(api, harald, promo.id, 8, 2_500);
  await expect(a.getByRole('status')).toHaveText(`${harald.name}’s move`, { timeout: HOLD_MS + LOAD_BUDGET });
  expect((await read(api, harald, promo.id)).chess.moves.at(-1)).toBe('b7a8q');
  expect(aSent.map((body) => JSON.parse(body).action)).toEqual([{ type: 'move', from: 'b7', to: 'a8', promotion: 'q' }]);

  // ---- Chess: the mating move is a move like any other until the server has it. ----
  aSent.length = 0;
  const mate = await table(api, arne, harald, 'chess', true);
  await playOut(api, arne, harald, mate.id, ['e2e4', 'e7e5', 'd1h5', 'b8c6', 'f1c4', 'g8f6']);
  await openTable(a, `/#/game/${mate.id}`);
  const h = await (await openContext('harald', harald.identity)).newPage();
  await openTable(h, `/#/game/${mate.id}`);
  await square(a, 'h5').click();
  await square(a, 'f7').click();
  await expect(holdBar(a)).toContainText('Qxf7# ·');
  await expect(a.getByRole('status')).toHaveText('Qxf7# is not sent yet. Undo or Send now.');
  // Not a finished game on either device: no result, no review, no rematch, no deletion.
  for (const page of [a, h]) {
    await expect(page.getByRole('button', { name: /^Play again/ })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Review the game' })).toHaveCount(0);
  }
  await expect(h.getByRole('status')).toHaveText(`${arne.name}’s move`);
  const before = await read(api, harald, mate.id);
  expect([before.status, before.moveCount]).toEqual(['active', 6]);
  await openSection(a, 'Moves');
  await expect(a.getByRole('list', { name: 'Moves' })).not.toContainText('Qxf7');

  // Sent, with the answer lost on the way back: it is the same request again, at once, and never a second move.
  await a.route('**/game-api/games/*/actions?*', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch();
    await route.abort('connectionreset');
  });
  await a.route('**/game-api/games/*', (route) => (route.request().method() === 'GET' ? route.abort('connectionreset') : route.fallback()));
  await a.getByRole('button', { name: 'Send now' }).click();
  await expect(a.getByText(/Couldn’t confirm whether your move was saved/)).toBeVisible(SYNC);
  await expect(a.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await a.unroute('**/game-api/games/*/actions?*');
  await a.getByRole('button', { name: 'Retry' }).click();
  await a.unroute('**/game-api/games/*');
  await expect(holdBar(a)).toHaveCount(0);
  await expect(a.getByRole('status')).toContainText('Checkmate', SYNC);
  // Every sending was the one request: the same ID, revision and move (intercepting a request makes the
  // browser report it more than once, so they are compared, not counted). The server has one move.
  expect(aSent.length).toBeGreaterThanOrEqual(2);
  expect(new Set(aSent).size).toBe(1);
  expect(JSON.parse(aSent[0])).toMatchObject({ expectedRevision: 6, action: { type: 'move', from: 'h5', to: 'f7' } });
  const done = await read(api, harald, mate.id);
  expect([done.status, done.termination, done.moveCount, done.chess.moves.at(-1)]).toEqual(['finished', 'checkmate', 7, 'h5f7']);
  // Now, and only now, both see the end.
  await expect(h.getByRole('status')).toContainText('Checkmate', SYNC);
  await expect(a.getByRole('button', { name: /^Play again/ })).toBeVisible();
});

test('a narrow phone: the countdown and both buttons fit under the board at 320 px and cover nothing', async ({ openContext, api }, testInfo) => {
  const run = `${Date.now()}-${testInfo.project.name}`;
  const [arne, harald] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run)];
  await friends(api, arne, harald);
  const game = await table(api, arne, harald, 'chess', true);
  const a = await (await openContext('arne', arne.identity)).newPage();
  await a.setViewportSize({ width: 320, height: 640 });
  await a.emulateMedia({ reducedMotion: 'reduce' });
  await openTable(a, `/#/game/${game.id}`);
  await square(a, 'e2').click();
  await square(a, 'e4').click();
  await expect(holdBar(a)).toBeVisible();
  const layout = await a.evaluate(() => {
    const box = (el: Element) => el.getBoundingClientRect();
    const bar = document.querySelector('.move-hold')!;
    const board = box(document.querySelector('.board-frame')!);
    const buttons = [...bar.querySelectorAll('button')].map(box);
    const b = box(bar);
    return {
      fits: b.left >= 0 && b.right <= window.innerWidth && document.documentElement.scrollWidth <= window.innerWidth,
      belowBoard: b.top >= board.bottom - 1,
      buttons: buttons.map((r) => ({ inside: r.left >= b.left && r.right <= b.right + 0.5, tall: Math.round(r.height), wide: Math.round(r.width) })),
      overlap: buttons.length === 2 && !(buttons[0].right <= buttons[1].left || buttons[1].right <= buttons[0].left || buttons[0].bottom <= buttons[1].top || buttons[1].bottom <= buttons[0].top),
      // Reduced motion: no moving bar; the seconds are in words.
      movingBar: getComputedStyle(bar.querySelector('.move-hold-time')!).display,
      text: bar.textContent,
    };
  });
  expect(layout.fits).toBe(true);
  expect(layout.belowBoard).toBe(true);
  expect(layout.overlap).toBe(false);
  for (const b of layout.buttons) {
    expect(b.inside).toBe(true);
    expect(b.tall).toBeGreaterThanOrEqual(44);
    expect(b.wide).toBeGreaterThanOrEqual(44);
  }
  expect(layout.movingBar).toBe('none');
  expect(layout.text).toMatch(/e4 · Sending in \d seconds?/);
  // Reachable by keyboard straight after the board, Undo first.
  await square(a, 'e4').focus();
  await a.keyboard.press('Tab');
  await expect(a.getByRole('button', { name: 'Undo' })).toBeFocused();
  await a.keyboard.press('Tab');
  await expect(a.getByRole('button', { name: 'Send now' })).toBeFocused();
  await a.keyboard.press('Shift+Tab');
  await a.keyboard.press('Enter');
  await expect(holdBar(a)).toHaveCount(0);
  await expect(square(a, 'e2')).toBeFocused();
});
