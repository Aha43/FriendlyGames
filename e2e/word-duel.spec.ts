// Word duel through the real pages and the real backend (#177): from the challenge to the final
// boards, with both players guessing independently and every clue the server's own. Throwaway
// players and made-up words only; nothing here is kept in a trace, a video or a screenshot.
import type { Page } from '@playwright/test';
import { cluesFor } from '../supabase/functions/_shared/wordduel/rules';
import { expect, lobbyLoaded, lobbyTab, openLobby, showTab, startGame, test, theirTurn, uniqueName, yourTurn } from './fixtures';

/** What this site declares on every request. */
const SITE = '?types=chess,chess960,yatzy,wordduel&contract=3';
type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Player {
  name: string;
  email: string;
  id: string;
  credential: string;
  identity: { playerId: string; displayName: string; credential: string };
}
async function player(api: Api, base: string, run: string, name = uniqueName(base)): Promise<Player> {
  const email = `${base.toLowerCase()}-${run}@example.test`;
  const entered = await api('POST', '/players', { data: { email, displayName: name }, expect: 201 });
  return { name, email, id: entered.player.id, credential: entered.deviceCredential, identity: { playerId: entered.player.id, displayName: name, credential: entered.deviceCredential } };
}
async function connect(api: Api, a: Player, b: Player) {
  const { invitation } = await api('POST', '/friend-invitations', { credential: a.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
  await api('POST', '/friend-invitations/accept', { credential: b.credential, data: { token: invitation.token }, expect: 200 });
}
/** A duel made through the API, for the journeys that are about something later: the host is p1. */
async function duel(api: Api, host: Player, guest: Player, language: 'en' | 'no', words?: [string, string]): Promise<string> {
  const { challenge } = await api('POST', `/challenges${SITE}`, { credential: host.credential, data: { requestId: crypto.randomUUID(), type: 'wordduel', language, friendPlayerId: guest.id }, expect: 201 });
  const id = (await api('POST', `/challenges/${challenge.id}/accept${SITE}`, { credential: guest.credential, expect: 200 })).game.id as string;
  if (words) {
    await act(api, host, id, { type: 'word', word: words[0] });
    await act(api, guest, id, { type: 'word', word: words[1] });
  }
  return id;
}
const act = (api: Api, who: Player, gameId: string, action: Record<string, unknown>) =>
  api('POST', `/games/${gameId}/actions${SITE}`, { credential: who.credential, data: { requestId: crypto.randomUUID(), action }, expect: 200 });
const seen = async (api: Api, who: Player, gameId: string) => (await api('GET', `/games/${gameId}${SITE}`, { credential: who.credential, expect: 200 })).game;

const status = (page: Page) => page.getByRole('status').first();
const letters = (page: Page) => page.getByRole('group', { name: 'Letters' });
const row = (page: Page, n: number) => page.getByRole('group', { name: new RegExp(`^Guess ${n}[:,]`) });
const tiles = (page: Page, n: number) => row(page, n).getByRole('img').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
const SAY = { correct: 'right place', present: 'elsewhere in the word', absent: 'not in the word' } as const;
/** What the page must show for a guess: the server's clues, as the rules give them for these two words. */
const expected = (target: string, guess: string) => [...guess].map((letter, i) => `${letter}: ${SAY[cluesFor(target, guess)[i]]}`);

async function openDuel(page: Page, gameId: string) {
  await page.goto(`/#/game/${gameId}`);
  await expect(page.getByRole('region', { name: /^Word duel with / })).toBeVisible();
}
/** Type a word, look at the spelling that will be locked, and lock it. */
async function lockWord(page: Page, typed: string, canonical: string) {
  await page.getByLabel(/^Your word for /).fill(typed);
  await page.getByRole('button', { name: 'Check spelling' }).click();
  await expect(page.getByRole('group', { name: `Your word: ${canonical}` })).toBeVisible();
  await page.getByRole('button', { name: `Lock ${canonical}` }).click();
  await expect(page.getByRole('button', { name: `Lock ${canonical}` })).toHaveCount(0);
}
/** A guess by the letter buttons on the page. */
async function tapGuess(page: Page, word: string) {
  for (const letter of word) await letters(page).getByRole('button', { name: new RegExp(`^${letter}(,|$)`) }).click();
  await letters(page).getByRole('button', { name: 'Guess' }).click();
}
/** Letters from the player's own keyboard, one key at a time (also Æ, Ø and Å, which have keys of their own). */
async function typeLetters(page: Page, text: string) {
  // The board takes keys once it is on the page with its letters. Typed a moment earlier, the
  // first keys go nowhere (seen in CI: "OTH" for "SLOTH"), which is the test's haste, not the page's.
  await letters(page).waitFor();
  for (const letter of text.toLowerCase()) {
    // Playwright's keyboard is a US one and has no Æ, Ø or Å key: for those the same key event a
    // Norwegian keyboard gives is sent to whatever has focus.
    if (/[a-z]/.test(letter)) await page.keyboard.press(letter);
    else await page.evaluate((key) => void (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })), letter);
  }
}
/** A guess by the player's own keyboard. */
async function typeGuess(page: Page, word: string) {
  await typeLetters(page, word);
  await page.keyboard.press('Enter');
}
/** The page never needs sideways scrolling. */
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
const kept = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + decodeURIComponent(location.href));

test('a Norwegian duel from the challenge to the final boards: both choose and guess on their own, with Æ, Ø and Å', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const [arne, harald] = [await player(api, 'Arne', run), await player(api, 'Harald', run)];
  await connect(api, arne, harald);
  const a = await (await openContext('arne', arne.identity)).newPage();
  const b = await (await openContext('harald', harald.identity)).newPage();

  // Arne asks: one more card, Norwegian unless he says otherwise, nobody chosen for him.
  await openLobby(a);
  await startGame(a);
  await a.getByRole('radio', { name: 'Word duel' }).check();
  await expect(a.getByRole('group', { name: 'Language' }).getByRole('radio', { name: 'Norwegian' })).toBeChecked();
  await expect(a.getByRole('button', { name: 'Send challenge' })).toBeDisabled();
  await a.getByRole('radio', { name: harald.name, exact: true }).check();
  await a.getByRole('button', { name: 'Send challenge' }).click();
  await expect(a.getByText(`Challenge sent to ${harald.name}.`)).toBeVisible();
  await fits(a);
  // Nothing has started: neither has a game.
  expect((await api('GET', `/games${SITE}`, { credential: arne.credential, expect: 200 })).games).toEqual([]);

  // Harald is asked, sees the game and the language, and accepts.
  await openLobby(b);
  const asked = b.getByRole('list', { name: 'Challenges to answer' });
  await expect(asked.getByText(`${arne.name} challenges you to Word duel (Norwegian)`)).toBeVisible();
  await asked.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.getByRole('region', { name: `Word duel with ${arne.name}` })).toBeVisible();
  await expect(status(b)).toHaveText(`Choose a word for ${arne.name}`);
  const gameId = new URL(b.url()).hash.split('/').pop()!;

  // The same duel needs both of them at once.
  await openLobby(a);
  await expect(yourTurn(a).getByRole('link', { name: new RegExp(`vs ${harald.name}.*Choose your word`) })).toBeVisible();
  expect((await seen(api, harald, gameId)).canAct).toBe(true);
  await yourTurn(a).getByRole('link').click();

  // Arne chooses by keyboard alone: typed lower case, shown as it will be locked, locked on a yes.
  await a.getByLabel(`Your word for ${harald.name}`).focus();
  await a.keyboard.type('gråte');
  await a.keyboard.press('Enter');
  await expect(a.getByText('Lock this word?')).toBeFocused();
  await expect(a.getByRole('group', { name: 'Your word: GRÅTE' })).toBeVisible();
  await a.keyboard.press('Tab');
  await expect(a.getByRole('button', { name: 'Lock GRÅTE' })).toBeFocused();
  await a.keyboard.press('Enter');
  await expect(status(a)).toHaveText('Word locked—waiting for your opponent.');
  await fits(a);
  // The word is in the page's memory and on the server: not in storage, not in the address.
  expect(await kept(a)).not.toMatch(/GRÅTE|gråte/);

  // Harald is told that Arne has locked, and nothing of the word.
  await expect(b.getByText(`${arne.name}: word locked.`, { exact: false })).toBeVisible();
  await expect(b.locator('body')).not.toContainText('GRÅTE');
  await lockWord(b, 'ørret', 'ØRRET');
  await expect(status(b)).toHaveText('Your guess · 6 left');
  await expect(status(a)).toHaveText('Your guess · 6 left');
  await expect(a.locator('body')).not.toContainText('ØRRET');

  // Arne's first guess, by the letters on the page, Å among them. The clues are the server's.
  await tapGuess(a, 'SLÅTT');
  await expect(status(a)).toHaveText('Your guess · 5 left');
  expect(await tiles(a, 1)).toEqual(expected('ØRRET', 'SLÅTT'));
  await expect(letters(a).getByRole('button', { name: 'T, right place' })).toBeVisible();
  await fits(a);

  // Harald guesses meanwhile, by keyboard, Æ in it. Arne's guess neither stops nor shows in his.
  await typeGuess(b, 'BÆRER');
  await expect(status(b)).toHaveText('Your guess · 5 left');
  expect(await tiles(b, 1)).toEqual(expected('GRÅTE', 'BÆRER'));
  await expect(b.locator('body')).not.toContainText('SLÅTT');

  // Arne types two letters and reloads: what is saved is there, what was only typed is not.
  await typeLetters(a, 'ør');
  await expect(row(a, 2)).toHaveAccessibleName('Guess 2, not sent yet: ØR');
  expect(await kept(a)).not.toMatch(/SLÅTT|ØR"|GRÅTE/);
  await a.reload();
  await expect(row(a, 1)).toHaveAccessibleName('Guess 1: SLÅTT');
  await expect(row(a, 2)).toHaveAccessibleName('Guess 2: nothing typed yet');
  await expect(a.getByText(`Your word for ${harald.name}:`)).toContainText(`GRÅTE · ${harald.name}: still guessing`);
  await expect(a.locator('body')).not.toContainText('BÆRER');

  // Arne finds it on his second guess and waits. He is told nothing of Harald's board.
  await typeGuess(a, 'ØRRET');
  await expect(status(a)).toHaveText(`You have finished · waiting for ${harald.name}`);
  await expect(a.getByText('You found the word in 2 guesses.', { exact: false })).toBeVisible();
  await expect(letters(a)).toHaveCount(0);
  await expect(a.locator('body')).not.toContainText('BÆRER');
  // Now it waits for Harald alone: Waiting for Arne, Needs you for Harald.
  await openLobby(a);
  await showTab(a, 'Waiting');
  await expect(theirTurn(a).getByRole('link', { name: new RegExp(`vs ${harald.name}.*You have finished`) })).toBeVisible();
  await expect(b.getByText(`${arne.name}: has finished`, { exact: false })).toBeVisible();

  // Harald needs three. Both then see both words, both boards and why Arne won.
  await typeGuess(b, 'GRÅTT');
  await tapGuess(b, 'GRÅTE');
  await expect(status(b)).toHaveText(`${arne.name} won`);
  await expect(b.getByText(`${arne.name} found the word in 2 guesses; you needed 3.`)).toBeVisible();
  await openDuel(a, gameId);
  await expect(status(a)).toHaveText('You won');
  await expect(a.getByText(`You found the word in 2 guesses; ${harald.name} needed 3.`)).toBeVisible();
  const theirs = a.getByRole('group', { name: `${harald.name}’s board, guessing GRÅTE` });
  await expect(theirs.getByRole('group')).toHaveCount(3);
  expect(await theirs.getByRole('group', { name: 'Guess 2: GRÅTT' }).getByRole('img').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(expected('GRÅTE', 'GRÅTT'));
  await expect(a.getByRole('group', { name: 'Your board, guessing ØRRET' }).getByRole('group')).toHaveCount(2);
  await fits(a);
  await fits(b);

  // One result under Finished, as a Word duel of its own.
  await openLobby(a);
  await showTab(a, 'Finished');
  await expect(a.getByRole('heading', { name: 'Word duels (1)' })).toBeVisible();
  await expect(a.getByRole('list', { name: 'Finished Word duels' }).getByRole('link')).toContainText(['Won']);
});

test('an English duel by a link ends in a draw, is played again by a challenge, and the rematch left in setup has no result', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const [arne, harald] = [await player(api, 'Arne', run), await player(api, 'Harald', run)];
  const a = await (await openContext('arne', arne.identity)).newPage();
  const b = await (await openContext('harald', harald.identity)).newPage();

  // Arne knows nobody here yet: he makes a link, in English.
  await openLobby(a);
  await startGame(a);
  await a.getByRole('radio', { name: 'Word duel' }).check();
  await a.getByRole('radio', { name: 'English' }).check();
  await a.getByLabel('Friend’s email').fill(harald.email);
  await a.getByRole('button', { name: 'Create challenge link' }).click();
  await expect(a.getByText('Your Word duel challenge is ready.', { exact: false })).toBeVisible();
  const link = await a.locator('input[readonly]:visible').first().inputValue();

  // Harald opens it: who asks, which game, which language. Opening accepts nothing.
  await b.goto(link);
  await expect(b.getByRole('heading', { name: `${arne.name} challenges you to Word duel (English)` })).toBeVisible();
  expect((await api('GET', `/games${SITE}`, { credential: harald.credential, expect: 200 })).games).toEqual([]);
  await b.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(b.getByRole('region', { name: `Word duel with ${arne.name}` })).toBeVisible();
  const first = new URL(b.url()).hash.split('/').pop()!;
  // An English game has no Æ, Ø or Å to choose from.
  await lockWord(b, 'crane', 'CRANE');
  await openDuel(a, first);
  await lockWord(a, 'plant', 'PLANT');
  await expect(letters(a).getByRole('button')).toHaveCount(28);

  // Two guesses each: the same number is a draw.
  await typeGuess(a, 'SLOTH');
  // Harald's page finds out by looking that both words are locked.
  await expect(status(b)).toHaveText('Your guess · 6 left');
  await typeGuess(b, 'BRICK');
  await expect(row(b, 1)).toHaveAccessibleName('Guess 1: BRICK');
  await tapGuess(b, 'PLANT');
  await expect(status(b)).toHaveText(`You have finished · waiting for ${arne.name}`);
  await tapGuess(a, 'CRANE');
  await expect(status(a)).toHaveText('Draw');
  await expect(a.getByText('You both found the word in 2 guesses.')).toBeVisible();
  await expect(status(b)).toHaveText('Draw');

  // Arne asks to play again: a challenge, which Harald answers on the finished game.
  await a.getByRole('button', { name: 'Play again in English' }).click();
  await expect(a.getByRole('list', { name: 'Rematch' })).toContainText(`Your Word duel (English) challenge to ${harald.name}`);
  await b.reload();
  const rematch = b.getByRole('list', { name: 'Rematch' });
  await expect(rematch).toContainText(`${arne.name} challenges you to Word duel (English)`);
  await rematch.getByRole('button', { name: 'Accept', exact: true }).click();
  // A fresh game: setup again, and nothing of the old words.
  await expect(status(b)).toHaveText(`Choose a word for ${arne.name}`);
  const second = new URL(b.url()).hash.split('/').pop()!;
  expect(second).not.toBe(first);
  await expect(b.locator('body')).not.toContainText(/PLANT|CRANE/);
  await lockWord(b, 'quilt', 'QUILT');

  // Arne finds the rematch from the finished game, and leaves it before choosing: no result.
  await a.reload();
  await a.getByRole('link', { name: 'Go to the rematch' }).click();
  await expect(status(a)).toHaveText(`Choose a word for ${harald.name}`);
  await a.getByText('Game', { exact: true }).click();
  await a.getByRole('button', { name: 'Leave game…' }).click();
  await expect(a.getByRole('group', { name: 'Confirm leaving the game' })).toContainText('It ends with no result');
  await a.getByRole('button', { name: 'Leave game', exact: true }).click();
  await expect(status(a)).toHaveText('No result');
  await expect(a.getByText('You left before both words were locked.')).toBeVisible();
  // Harald is told who left. His locked word is gone, and was never shown to Arne.
  await expect(status(b)).toHaveText('No result');
  await expect(b.getByText(`${arne.name} left before both words were locked.`)).toBeVisible();
  await expect(b.locator('body')).not.toContainText('QUILT');
  await expect(a.locator('body')).not.toContainText('QUILT');
  expect(JSON.stringify(await seen(api, harald, second))).not.toContain('QUILT');

  // Finished: the draw and the game with no result are two different things, and only one is counted.
  await openLobby(b);
  await showTab(b, 'Finished');
  await expect(b.getByRole('heading', { name: 'Word duels (2)' })).toBeVisible();
  await expect(b.getByRole('list', { name: 'Word duel results by opponent' })).toContainText(`${arne.name}: 0 wins, 1 draw, 0 losses · 1 game with no result, not counted`);
  await expect(b.getByRole('list', { name: 'Finished Word duels' }).getByRole('link')).toContainText(['No result', 'Draw']);
});

test('at 320 px with long names: six guesses used up, a resignation, both boards, and deleting the finished duel with its warning', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  // Forty characters each, with nothing to break at.
  const long = (base: string) => `${base}${crypto.randomUUID().replaceAll('-', '')}`.slice(0, 40);
  const arne = await player(api, 'Arne', run, long('Maximilianalexander'));
  const harald = await player(api, 'Harald', run, long('Wilhelminecharlotte'));
  // Met only through this duel, by a link.
  const made = await api('POST', `/challenges${SITE}`, { credential: arne.credential, data: { requestId: crypto.randomUUID(), type: 'wordduel', language: 'en', friendEmail: harald.email }, expect: 201 });
  const gameId = (await api('POST', `/challenges/link/accept${SITE}`, { credential: harald.credential, data: { token: made.link.token }, expect: 200 })).game.id as string;
  await act(api, arne, gameId, { type: 'word', word: 'PLANT' });
  await act(api, harald, gameId, { type: 'word', word: 'CRANE' });

  const a = await (await openContext('arne', arne.identity)).newPage();
  const b = await (await openContext('harald', harald.identity)).newPage();
  for (const page of [a, b]) await page.setViewportSize({ width: 320, height: 640 });
  await openDuel(a, gameId);
  await fits(a);
  // Every letter can be hit: at least 24 px wide and 44 px high on the narrowest screen.
  const sizes = await letters(a).getByRole('button').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((box) => [box.width, box.height]));
  expect(Math.min(...sizes.map(([width]) => width))).toBeGreaterThanOrEqual(24);
  expect(Math.min(...sizes.map(([, height]) => height))).toBeGreaterThanOrEqual(44);

  // Six guesses that find nothing: no seventh, and the same waiting as someone who found it.
  for (const [i, word] of ['SLOTH', 'BRICK', 'JUMPY', 'VIXEN', 'WALTZ', 'FUDGY'].entries()) {
    await (i % 2 ? tapGuess(a, word) : typeGuess(a, word));
    await expect(row(a, i + 1)).toHaveAccessibleName(`Guess ${i + 1}: ${word}`);
  }
  await expect(status(a)).toHaveText(`You have finished · waiting for ${harald.name}`);
  await expect(a.getByText('You have used all six guesses without finding the word.', { exact: false })).toBeVisible();
  await expect(letters(a)).toHaveCount(0);
  await expect(a.locator('body')).not.toContainText('CRANE');
  await fits(a);

  // Harald resigns instead of guessing: asked once, and it is a forfeit.
  await openDuel(b, gameId);
  await expect(b.getByText(`${arne.name}: has finished`, { exact: false })).toBeVisible();
  await b.getByText('Game', { exact: true }).click();
  // A whole guess is typed and not sent. Enter on the question about resigning must not send it.
  await typeLetters(b, 'sloth');
  await expect(row(b, 1)).toHaveAccessibleName('Guess 1, not sent yet: SLOTH');
  await b.getByRole('button', { name: 'Resign…' }).click();
  await expect(b.getByRole('group', { name: 'Confirm resignation' })).toContainText(`${arne.name} wins.`);
  await expect(b.getByText(/^Resign this game\?/)).toBeFocused();
  await b.keyboard.press('Enter');
  await expect(b.getByRole('group', { name: 'Confirm resignation' })).toBeVisible();
  await expect(status(b)).toHaveText('Your guess · 6 left');
  expect((await seen(api, harald, gameId)).moveCount).toBe(0);
  await b.getByRole('button', { name: 'Resign', exact: true }).click();
  await expect(status(b)).toHaveText(`${arne.name} won`);
  await expect(b.getByText(`You resigned, so ${arne.name} wins.`)).toBeVisible();
  await fits(b);
  await expect(status(a)).toHaveText('You won');
  await expect(a.getByText(`${harald.name} resigned, so you win.`)).toBeVisible();
  // Both boards, one above the other on this screen; Harald's has no guesses.
  const boards = await a.locator('.duel-side').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
  expect(boards[1]).toBeGreaterThan(boards[0]);
  await expect(a.getByRole('group', { name: 'Your board, guessing CRANE' }).getByRole('group')).toHaveCount(6);
  await expect(a.getByRole('group', { name: `${harald.name}’s board, guessing PLANT` })).toContainText('No guesses were made.');
  await fits(a);

  // Deleting it: named, warned about the last game shared, and gone for both.
  await a.getByRole('button', { name: 'Delete game…' }).click();
  const confirm = a.getByRole('group', { name: 'Confirm deleting this game' });
  await expect(confirm).toContainText(`Word duel with ${harald.name}, finished`);
  await expect(confirm).toContainText(`This is the last game you share with ${harald.name}.`);
  await fits(a);
  await confirm.getByRole('button', { name: 'Delete game', exact: true }).click();
  await lobbyLoaded(a);
  await expect(a.getByRole('status').filter({ hasText: /deleted/i })).toBeVisible();
  await api('GET', `/games/${gameId}${SITE}`, { credential: harald.credential, expect: 404 });
});

test('an answer that is lost on the way back: the word is locked once and the guess made once, by trying again or by looking', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const [arne, harald] = [await player(api, 'Arne', run), await player(api, 'Harald', run)];
  await connect(api, arne, harald);
  const gameId = await duel(api, arne, harald, 'en');
  const a = await (await openContext('arne', arne.identity)).newPage();
  // `reach`: the request arrives at the server and its answer is dropped. `block`: it never arrives.
  let lose: 'reach' | 'block' | null = null;
  let sent = 0;
  await a.route('**/game-api/games/*/actions*', async (route) => {
    if (route.request().method() !== 'POST' || lose === null) return route.continue();
    sent += 1;
    if (lose === 'reach') await route.fetch().catch(() => undefined);
    await route.abort('connectionreset');
  });
  await openDuel(a, gameId);

  // The lock arrives, its answer does not. The page says it does not know, and asks nothing new.
  lose = 'reach';
  await a.getByLabel(/^Your word for /).fill('plant');
  await a.getByRole('button', { name: 'Check spelling' }).click();
  await a.getByRole('button', { name: 'Lock PLANT' }).click();
  await expect(a.getByText('Couldn’t confirm whether your word was locked', { exact: false })).toBeVisible();
  expect(sent).toBeGreaterThanOrEqual(1);
  expect((await seen(api, arne, gameId)).wordduel.you.word).toBe('PLANT');
  lose = null;
  await a.getByRole('button', { name: 'Try again' }).click();
  await expect(status(a)).toHaveText('Word locked—waiting for your opponent.');
  await act(api, harald, gameId, { type: 'word', word: 'CRANE' });
  await expect(status(a)).toHaveText('Your guess · 6 left');

  // A guess that arrives without its answer: the page finds it on the board by looking, and sends nothing again.
  lose = 'reach';
  sent = 0;
  await typeGuess(a, 'SLOTH');
  await expect(a.getByText('Couldn’t confirm whether your guess was saved', { exact: false })).toBeVisible();
  const afterLoss = sent;
  lose = null;
  await expect(row(a, 1)).toHaveAccessibleName('Guess 1: SLOTH');
  await expect(a.getByText('Couldn’t confirm', { exact: false })).toHaveCount(0);
  await expect(status(a)).toHaveText('Your guess · 5 left');
  expect(sent).toBe(afterLoss);
  expect((await seen(api, arne, gameId)).moveCount).toBe(1);

  // A guess that never arrives: nothing is saved until the player tries again, and then once.
  lose = 'block';
  await typeGuess(a, 'BRICK');
  await expect(a.getByText('Couldn’t confirm whether your guess was saved', { exact: false })).toBeVisible();
  expect((await seen(api, arne, gameId)).moveCount).toBe(1);
  // The keys are off meanwhile: nothing else can be sent in its place.
  await expect(letters(a).getByRole('button', { name: 'Guess' })).toBeDisabled();
  lose = null;
  await a.getByRole('button', { name: 'Try again' }).click();
  await expect(row(a, 2)).toHaveAccessibleName('Guess 2: BRICK');
  expect((await seen(api, arne, gameId)).moveCount).toBe(2);
  expect(await tiles(a, 2)).toEqual(expected('CRANE', 'BRICK'));
});

test('another player enters in the same browser while a guess is being typed: the tab shows their side, and nothing is sent for the one who left', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const [arne, harald] = [await player(api, 'Arne', run), await player(api, 'Harald', run)];
  await connect(api, arne, harald);
  const gameId = await duel(api, arne, harald, 'en', ['PLANT', 'CRANE']);
  // A second sign-in of Arne's, to ask the server about his side after this browser has logged him out.
  const elsewhere = (await api('POST', '/players', { data: { email: arne.email }, expect: 200 })).deviceCredential as string;

  const browser = await openContext('shared', arne.identity);
  const tab = await browser.newPage();
  await openDuel(tab, gameId);
  await typeGuess(tab, 'SLOTH');
  await expect(row(tab, 1)).toHaveAccessibleName('Guess 1: SLOTH');
  await typeLetters(tab, 'bri');
  await expect(row(tab, 2)).toHaveAccessibleName('Guess 2, not sent yet: BRI');

  // In another tab of the same browser Arne logs out and Harald enters his email.
  const other = await browser.newPage();
  await openLobby(other);
  await other.getByRole('button', { name: `Your details, ${arne.name}` }).click();
  await other.getByRole('button', { name: 'Log out' }).click();
  await other.getByLabel('Your email').fill(harald.email);
  await other.getByRole('button', { name: 'Continue' }).click();
  await lobbyLoaded(other);

  // The first tab is Harald's now. It left Arne's game when he was logged out; nothing Arne typed
  // or guessed is on it. Opening the same duel there shows Harald's own side of it.
  await tab.bringToFront();
  await lobbyLoaded(tab);
  await expect(tab.getByRole('button', { name: `Your details, ${harald.name}` })).toBeVisible();
  await expect(tab.locator('body')).not.toContainText(/SLOTH|BRI\b/);
  await yourTurn(tab).getByRole('link', { name: new RegExp(`vs ${arne.name}`) }).click();
  await expect(tab.getByRole('region', { name: `Word duel with ${arne.name}` })).toBeVisible();
  await expect(tab.getByText(`Your word for ${arne.name}:`)).toContainText('CRANE');
  await expect(row(tab, 1)).toHaveAccessibleName('Guess 1: nothing typed yet');
  await expect(tab.locator('body')).not.toContainText(/SLOTH|BRI\b/);
  // What is typed now is Harald's guess, sent as his first.
  await typeGuess(tab, 'JUMPY');
  await expect(row(tab, 1)).toHaveAccessibleName('Guess 1: JUMPY');
  // Arne's side is as he left it: one guess, and the half-typed one was never sent.
  const arnes = (await api('GET', `/games/${gameId}${SITE}`, { credential: elsewhere, expect: 200 })).game;
  expect(arnes.wordduel.you.guesses.map((g: { word: string }) => g.word)).toEqual(['SLOTH']);
  expect((await seen(api, harald, gameId)).wordduel.you.guesses.map((g: { word: string }) => g.word)).toEqual(['JUMPY']);
});

test('deleting a profile during duels says what happens to each by its phase, and the opponents then see an anonymous player', async ({ openContext, api }, testInfo) => {
  test.slow();
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const [arne, harald, ingrid] = [await player(api, 'Arne', run), await player(api, 'Harald', run), await player(api, 'Ingrid', run)];
  await connect(api, arne, harald);
  await connect(api, arne, ingrid);
  // With Harald: Arne has locked, Harald has not. With Ingrid: both locked, Ingrid has guessed.
  const setup = await duel(api, arne, harald, 'no');
  await act(api, arne, setup, { type: 'word', word: 'KVIST' });
  const playing = await duel(api, ingrid, arne, 'en', ['PLANT', 'CRANE']);
  await act(api, ingrid, playing, { type: 'guess', word: 'SLOTH', attempt: 1 });

  const a = await (await openContext('arne', arne.identity)).newPage();
  await openLobby(a);
  await a.getByRole('button', { name: `Your details, ${arne.name}` }).click();
  await a.getByRole('button', { name: 'Delete profile…' }).click();
  const dialog = a.getByRole('dialog', { name: `Delete your profile, ${arne.name}?` });
  await expect(dialog).toContainText(`Your Word duel with ${harald.name} ends with no result: the words are not both locked yet, so nobody wins and no word is shown.`);
  await expect(dialog).toContainText(`You resign your Word duel with ${ingrid.name}: ${ingrid.name} wins, and both words and boards are shown to ${ingrid.name}.`);
  await expect(dialog).not.toContainText(/KVIST|PLANT|CRANE|SLOTH/);
  await dialog.getByLabel('Type your email to confirm').fill(arne.email);
  await dialog.getByRole('button', { name: 'Delete my profile' }).click();
  await expect(a.getByLabel('Your email')).toBeVisible();

  // Harald: no result, no word, and no name for who left.
  const b = await (await openContext('harald', harald.identity)).newPage();
  await openDuel(b, setup);
  await expect(b.getByRole('region', { name: 'Word duel with Deleted player' })).toBeVisible();
  await expect(status(b)).toHaveText('No result');
  await expect(b.getByText('Deleted player left before both words were locked.')).toBeVisible();
  await expect(b.locator('body')).not.toContainText(/KVIST/);
  await expect(b.locator('body')).not.toContainText(arne.name);
  // Ingrid: a win by forfeit, both boards shown, and nobody to play again with.
  const c = await (await openContext('ingrid', ingrid.identity)).newPage();
  await openDuel(c, playing);
  await expect(status(c)).toHaveText('You won');
  await expect(c.getByText('Deleted player resigned, so you win.')).toBeVisible();
  await expect(c.getByRole('group', { name: 'Your board, guessing CRANE' }).getByRole('group')).toHaveCount(1);
  await expect(c.getByRole('button', { name: /Play again/ })).toHaveCount(0);
  await expect(c.getByText('This player’s profile was deleted, so there is nobody to play again with.')).toBeVisible();
  await openLobby(c);
  await showTab(c, 'Finished');
  await expect(c.getByRole('list', { name: 'Finished Word duels' }).getByRole('link')).toContainText(['vs Deleted player']);
  await expect(lobbyTab(c, 'Finished')).toBeVisible();
});

test('a backend that does not say it knows Word duel: the game is not offered, and a duel that exists is still shown', async ({ openContext, api }, testInfo) => {
  const run = `${Date.now()}-${testInfo.project.name}-${crypto.randomUUID().slice(0, 8)}`;
  const [arne, harald] = [await player(api, 'Arne', run), await player(api, 'Harald', run)];
  await connect(api, arne, harald);
  await duel(api, arne, harald, 'en', ['PLANT', 'CRANE']);
  const a = await (await openContext('arne', arne.identity)).newPage();
  // The contract exactly as the backend before #176 (`d28dac7`) answers it: no `wordDuel`.
  await a.route('**/game-api/contract*', (route) =>
    route.fulfill({ json: { contract: { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, logout: true, legacyStarts: 'refused' } } }),
  );
  await openLobby(a);
  // That backend does not name the Undo choice either (#190), so the form offers none to turn off.
  await startGame(a, { undo: 'as offered' });
  await expect(a.getByRole('checkbox', { name: 'Undo before sending' })).toHaveCount(0);
  const games = a.getByRole('group', { name: 'Game' }).getByRole('radio');
  await expect(games).toHaveCount(2);
  expect(await games.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))).toEqual(['Chess', 'Yatzy']);
  await expect(a.getByRole('heading', { name: 'Start a game' }).locator('xpath=ancestor::section[1]')).not.toContainText('Word duel');
  // What exists is not hidden by that: the backend sent it, so it is shown and can be played.
  await openLobby(a);
  await yourTurn(a).getByRole('link', { name: new RegExp(`vs ${harald.name}`) }).click();
  await expect(status(a)).toHaveText('Your guess · 6 left');

  // Once the backend says it knows the game, the card is there.
  await a.unroute('**/game-api/contract*');
  await openLobby(a);
  await startGame(a);
  await expect(a.getByRole('group', { name: 'Game' }).getByRole('radio', { name: 'Word duel' })).toBeVisible();
});
