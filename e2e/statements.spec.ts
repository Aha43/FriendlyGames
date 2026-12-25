// Voice at the table (#189) through the real pages and the real backend: one current statement per
// player, written, replaced and cleared in one browser and read in another. Throwaway players and
// made-up phrases only; nothing here is kept in a trace, a video or a screenshot.
import type { Page } from '@playwright/test';
import { expect, lobbyLoaded, openLobby, openTable, test, uniqueName } from './fixtures';

/** What this site declares on every request. */
const SITE = '?types=chess,chess960,yatzy,wordduel&contract=3';
const ASKING = `${SITE}&statements=1`;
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
/** A game started by challenge: the host has the first seat (White, p1). */
async function started(api: Api, host: Player, guests: Player[], body: Record<string, unknown>): Promise<string> {
  // These journeys are about statements: their chess games are played with moves sent at once (#191).
  const chess = body.type === 'chess' || body.type === 'chess960' ? { moveGrace: false } : {};
  const { challenge } = await api('POST', `/challenges${SITE}`, { credential: host.credential, data: { requestId: crypto.randomUUID(), ...body, ...chess }, expect: 201 });
  let id = '';
  for (const guest of guests) id = (await api('POST', `/challenges/${challenge.id}/accept${SITE}`, { credential: guest.credential, expect: 200 })).game?.id ?? id;
  return id;
}
const chess = (api: Api, white: Player, black: Player) => started(api, white, [black], { type: 'chess', friendPlayerId: black.id });
const statementsOf = async (api: Api, who: Player, gameId: string) => (await api('GET', `/games/${gameId}${ASKING}`, { credential: who.credential, expect: 200 })).statements;
/** A statement published straight through the API, as the other player's browser would. */
async function say(api: Api, who: Player, gameId: string, text: string) {
  const now = await statementsOf(api, who, gameId);
  await api('POST', `/games/${gameId}/statement${ASKING}`, { credential: who.credential, data: { requestId: crypto.randomUUID(), expectedVersion: now.you.version, op: 'publish', text }, expect: 200 });
}

const voice = (page: Page) => page.locator('details.voice');
const heading = (page: Page) => voice(page).getByRole('heading', { name: /^Voice at the table/ });
const said = (page: Page) => voice(page).getByRole('list', { name: 'What each player says now' }).getByRole('listitem');
const editor = (page: Page) => voice(page).getByLabel('Your statement');
/** Open the area if it is closed (it opens by itself only when there is something to read). */
async function openVoice(page: Page) {
  await expect(heading(page)).toBeVisible();
  if (!(await voice(page).evaluate((el) => (el as HTMLDetailsElement).open))) await heading(page).click();
}
async function write(page: Page, text: string, button: 'Publish' | 'Replace') {
  await openVoice(page);
  await voice(page).getByRole('button', { name: button === 'Publish' ? 'Write a statement…' : 'Replace my statement…' }).click();
  await editor(page).fill(text);
  await voice(page).getByRole('button', { name: button, exact: true }).click();
  await expect(editor(page)).toHaveCount(0);
}
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
const kept = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + decodeURIComponent(location.href));
const run = (project: string) => `${Date.now()}-${project}-${crypto.randomUUID().slice(0, 8)}`;

test('chess: written in one browser and read in the other; replaced and cleared leave nothing behind; the game goes on untouched, and after it only clearing is left', async ({ openContext, api }, testInfo) => {
  test.slow();
  const id = run(testInfo.project.name);
  const [arne, harald] = [await player(api, 'Arne', id), await player(api, 'Harald', id)];
  await connect(api, arne, harald);
  const gameId = await chess(api, arne, harald);
  const a = await (await openContext('arne', arne.identity)).newPage();
  const b = await (await openContext('harald', harald.identity)).newPage();
  const urls: string[] = [];
  a.on('request', (request) => urls.push(request.url()));
  await openTable(a, `/#/game/${gameId}`);
  await openTable(b, `/#/game/${gameId}`);

  // Nobody has said anything: the area is there, closed, and says so when opened.
  await expect(heading(a)).toHaveText('Voice at the table');
  await openVoice(a);
  await expect(said(a)).toHaveText(['Nobody has written anything at this game.']);
  await fits(a);

  // Arne writes. Nothing is sent while he types; then it is his, under "You".
  const first = `Lykke til, ${harald.name.slice(0, 6)}! ${id.slice(-8)}`;
  await voice(a).getByRole('button', { name: 'Write a statement…' }).click();
  await expect(editor(a)).toBeFocused();
  await editor(a).pressSequentially('Lykke');
  expect((await statementsOf(api, arne, gameId)).you).toEqual({ text: null, version: 0 });
  await editor(a).fill(`  ${first}  `);
  await voice(a).getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(said(a)).toHaveText([`You${first}`]);
  await expect(heading(a)).toHaveText('Voice at the table (1)');
  // What was typed is in the page and on the server: not in storage, not in the address, not in any address asked.
  expect(await kept(a)).not.toContain('Lykke til');
  expect(urls.filter((url) => /Lykke|statement\?.*text/i.test(decodeURIComponent(url)))).toEqual([]);

  // Harald has a piece selected when it arrives: the area opens by itself with Arne's words under
  // Arne's name, and his selection is where it was.
  await expect(said(b)).toHaveText([`${arne.name}${first}`]);
  await expect(voice(b)).toHaveAttribute('open', '');
  await fits(b);

  // Arne moves; the statement made nothing stale. Harald answers with a move and with words.
  await a.locator('[data-square="e2"]').click();
  await a.locator('[data-square="e4"]').click();
  await expect(a.getByRole('status').first()).toHaveText(/’s move$/);
  await expect(b.getByRole('status').first()).toHaveText('Your move');
  await b.locator('[data-square="e7"]').click();
  await expect(b.locator('[data-square="e7"]')).toHaveAttribute('aria-selected', 'true');
  const second = `Takk! Kongebonden, altså ${id.slice(-8)}`;
  await say(api, arne, gameId, second); // Arne replaces his from elsewhere while Harald has a piece in hand
  await expect(said(b)).toHaveText([`${arne.name}${second}`]);
  await expect(b.locator('[data-square="e7"]')).toHaveAttribute('aria-selected', 'true');
  await b.locator('[data-square="e5"]').click();
  await expect(b.getByRole('status').first()).toHaveText(/’s move$/);
  // The old words are nowhere on either page.
  await expect(a.locator('body')).not.toContainText(first);
  await expect(b.locator('body')).not.toContainText(first);

  const reply = `I like måte ${id.slice(-8)}`;
  await write(b, reply, 'Publish');
  await expect(said(a)).toHaveText([`${harald.name}${reply}`, `You${second}`]);
  await expect(heading(a)).toHaveText('Voice at the table (2)');

  // Arne clears his: gone for both, Harald's stays.
  await voice(a).getByRole('button', { name: 'Clear my statement' }).click();
  await expect(said(a)).toHaveText([`${harald.name}${reply}`]);
  await expect(said(b)).toHaveText([`You${reply}`]);
  await expect(voice(a).getByRole('button', { name: 'Write a statement…' })).toBeVisible();

  // Arne writes once more and resigns. Afterwards nobody can write; each may clear their own.
  const last = `Bra spilt ${id.slice(-8)}`;
  await write(a, last, 'Publish');
  await a.getByText('Game', { exact: true }).click();
  await a.getByRole('button', { name: 'Resign…' }).click();
  await a.getByRole('group', { name: 'Confirm resignation' }).getByRole('button', { name: 'Resign', exact: true }).click();
  await expect(a.getByRole('status').first()).toHaveText(/won by resignation|You resigned/);
  await expect(voice(a).getByRole('button', { name: /Write|Replace/ })).toHaveCount(0);
  await expect(voice(a)).toContainText('The game is over: statements can be cleared, not written.');
  await expect(said(a)).toHaveText([`${harald.name}${reply}`, `You${last}`]);
  await b.reload();
  await openTable(b);
  await expect(said(b)).toHaveText([`${arne.name}${last}`, `You${reply}`]);
  await expect(voice(b).getByRole('button', { name: /Write|Replace/ })).toHaveCount(0);
  await voice(b).getByRole('button', { name: 'Clear my statement' }).click();
  await expect(said(b)).toHaveText([`${arne.name}${last}`]);
  expect((await statementsOf(api, arne, gameId)).others).toEqual([]);

  // A rematch is a new game: it starts with nobody having said anything.
  const again = await started(api, harald, [arne], { rematchOf: gameId });
  await openTable(b, `/#/game/${again}`);
  await expect(heading(b)).toHaveText('Voice at the table');
  expect(await statementsOf(api, harald, again)).toMatchObject({ you: { text: null, version: 0 }, others: [] });
});

test('Yatzy at 320 px with three seats and long names: everyone is heard, held dice stay held, and long or stacked text stays inside the page', async ({ openContext, api }, testInfo) => {
  test.slow();
  const id = run(testInfo.project.name);
  const long = (base: string) => `${base}${crypto.randomUUID().replaceAll('-', '')}`.slice(0, 40);
  const [arne, harald, ingrid] = [await player(api, 'Arne', id, long('Maximilianalexander')), await player(api, 'Harald', id, long('Wilhelminecharlotte')), await player(api, 'Ingrid', id)];
  await connect(api, arne, harald);
  await connect(api, arne, ingrid);
  const gameId = await started(api, arne, [harald, ingrid], { type: 'yatzy', mode: 'free', friendPlayerIds: [harald.id, ingrid.id] });
  const a = await (await openContext('arne', arne.identity)).newPage();
  await a.setViewportSize({ width: 320, height: 640 });
  await openTable(a, `/#/game/${gameId}`);
  await expect(heading(a)).toBeVisible();

  // Arne throws and keeps two dice. Then the others speak: one with 280 characters and no space
  // to break at, one with marks stacked sixty high on one letter.
  await a.getByRole('button', { name: 'Throw the dice' }).first().click();
  const dice = a.getByRole('group', { name: 'Your dice' }).getByRole('button');
  await dice.nth(0).click();
  await dice.nth(3).click();
  await expect(dice.nth(0)).toHaveAttribute('aria-pressed', 'true');
  const wide = `${'W'.repeat(272)}${id.slice(-8)}`;
  const tall = `Z${'\u0301'.repeat(60)} høyt ${id.slice(-8)}`;
  await say(api, harald, gameId, wide);
  await say(api, ingrid, gameId, tall);
  await expect(said(a)).toHaveCount(2);
  await expect(said(a).nth(0)).toContainText(harald.name);
  await expect(said(a).nth(1)).toContainText(ingrid.name);
  await expect(heading(a)).toHaveText('Voice at the table (2)');
  // The dice he kept are still kept, and the turn is where it was.
  await expect(dice.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(dice.nth(3)).toHaveAttribute('aria-pressed', 'true');
  await expect(dice.nth(1)).toHaveAttribute('aria-pressed', 'false');
  await fits(a);
  // The stacked marks stay inside their own box: nothing of it reaches above its item.
  const box = await said(a).nth(1).evaluate((item) => {
    const text = item.querySelector('.voice-text')!;
    return { clipped: getComputedStyle(text).overflow, inside: text.getBoundingClientRect().top >= item.getBoundingClientRect().top };
  });
  expect(box).toEqual({ clipped: 'hidden', inside: true });

  // He writes his own, three lines long, on the narrow screen; the editor and its buttons fit.
  await voice(a).getByRole('button', { name: 'Write a statement…' }).click();
  await editor(a).fill(`Første linje ${id.slice(-8)}\nAndre\nTredje`);
  await expect(voice(a).getByText(/^\d+ \/ 280$/)).toBeVisible();
  await fits(a);
  await voice(a).getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(said(a)).toHaveCount(3);
  expect((await statementsOf(api, ingrid, gameId)).others.map((o: { seat: string }) => o.seat)).toEqual(['p1', 'p2']);
  await fits(a);
  // The table still plays: the dice are his to throw again.
  await expect(a.getByRole('button', { name: /^Keep 2, throw 3/ }).first()).toBeEnabled();
});

test('Word duel: what is typed in the statement editor is no guess, Enter there sends nothing, and a statement tells nothing of the board', async ({ openContext, api }, testInfo) => {
  test.slow();
  const id = run(testInfo.project.name);
  const [arne, harald] = [await player(api, 'Arne', id), await player(api, 'Harald', id)];
  await connect(api, arne, harald);
  const gameId = await started(api, arne, [harald], { type: 'wordduel', language: 'en', friendPlayerId: harald.id });
  for (const [who, word] of [[arne, 'PLANT'], [harald, 'CRANE']] as const) {
    await api('POST', `/games/${gameId}/actions${SITE}`, { credential: who.credential, data: { requestId: crypto.randomUUID(), action: { type: 'word', word } }, expect: 200 });
  }
  const a = await (await openContext('arne', arne.identity)).newPage();
  await a.goto(`/#/game/${gameId}`);
  const row = (n: number) => a.getByRole('group', { name: new RegExp(`^Guess ${n}[:,]`) });
  await expect(row(1)).toHaveAccessibleName('Guess 1: nothing typed yet');
  await a.getByRole('group', { name: 'Letters' }).waitFor();
  for (const letter of 'slo') await a.keyboard.press(letter);
  await expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLO');

  await openVoice(a);
  await voice(a).getByRole('button', { name: 'Write a statement…' }).click();
  await expect(editor(a)).toBeFocused();
  // Two letters that would complete a guess, Enter, more letters, Backspace: all into the editor.
  for (const key of ['t', 'h', 'Enter', 'x', 'y', 'Backspace']) await a.keyboard.press(key);
  await expect(editor(a)).toHaveValue('th\nx');
  await expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLO');
  expect((await api('GET', `/games/${gameId}${SITE}`, { credential: arne.credential, expect: 200 })).game.moveCount).toBe(0);
  expect((await statementsOf(api, arne, gameId)).you.version).toBe(0);

  const text = `Hvor mange forsøk? ${id.slice(-8)}`;
  await editor(a).fill(text);
  await voice(a).getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(said(a)).toHaveText([`You${text}`]);
  // The board's own draft survived all of it, and the keys are the board's again.
  await expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLO');
  await a.locator('body').click({ position: { x: 5, y: 5 } });
  for (const letter of 'th') await a.keyboard.press(letter);
  await expect(row(1)).toHaveAccessibleName('Guess 1, not sent yet: SLOTH');
  // What Harald is sent with the statement holds nothing of Arne's board or word.
  const sent = JSON.stringify(await api('GET', `/games/${gameId}${ASKING}`, { credential: harald.credential, expect: 200 }));
  expect(sent).toContain(text);
  expect(sent).not.toMatch(/PLANT|SLO/);
});

test('an answer that is lost on the way back: the statement is published once, found by looking or by trying again, and never claimed either way meanwhile', async ({ openContext, api }, testInfo) => {
  test.slow();
  const id = run(testInfo.project.name);
  const [arne, harald] = [await player(api, 'Arne', id), await player(api, 'Harald', id)];
  await connect(api, arne, harald);
  const gameId = await chess(api, arne, harald);
  const a = await (await openContext('arne', arne.identity)).newPage();
  // `reach`: the request arrives and its answer is dropped. `block`: it never arrives.
  let lose: 'reach' | 'block' | null = null;
  let sent = 0;
  await a.route('**/game-api/games/*/statement*', async (route) => {
    if (route.request().method() !== 'POST' || lose === null) return route.continue();
    sent += 1;
    if (lose === 'reach') await route.fetch().catch(() => undefined);
    await route.abort('connectionreset');
  });
  await openTable(a, `/#/game/${gameId}`);
  await openVoice(a);

  // It arrives; the answer does not, however often the page's own repeats ask. Whether the page
  // gets to say "couldn't confirm" before its next look at the game is a matter of a second or
  // two; what must hold is the end of it: found by looking, written once, no doubt left.
  const first = `Kom dette fram? ${id.slice(-8)}`;
  lose = 'reach';
  await voice(a).getByRole('button', { name: 'Write a statement…' }).click();
  await editor(a).fill(first);
  await voice(a).getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(said(a)).toHaveText([`You${first}`]);
  await expect(voice(a).getByRole('alert')).toHaveCount(0);
  await expect(editor(a)).toHaveCount(0);
  await expect(voice(a)).not.toContainText(/can’t be told|was not published/);
  expect(sent).toBeGreaterThanOrEqual(1);
  expect((await statementsOf(api, arne, gameId)).you).toEqual({ text: first, version: 1 });
  lose = null;

  // A replacement that never arrives: nothing changes until he tries again, and then once.
  const second = `Andre forsøk ${id.slice(-8)}`;
  lose = 'block';
  await voice(a).getByRole('button', { name: 'Replace my statement…' }).click();
  await editor(a).fill(second);
  await voice(a).getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(voice(a).getByRole('alert')).toContainText('Couldn’t confirm whether your statement was published.');
  await expect(editor(a)).toBeDisabled();
  await expect(editor(a)).toHaveValue(second);
  expect((await statementsOf(api, arne, gameId)).you).toEqual({ text: first, version: 1 });
  // He leaves the game for Your games and comes back: the write is still unanswered, its warning
  // is there again, and nothing else can be written in its place. What he typed did not survive the page.
  await a.goto('/#/');
  await lobbyLoaded(a);
  await openTable(a, `/#/game/${gameId}`);
  await expect(voice(a).getByRole('alert')).toContainText('Couldn’t confirm whether your statement was published.');
  await expect(editor(a)).toHaveCount(0);
  await expect(voice(a).getByRole('button', { name: 'Replace my statement…' })).toBeDisabled();
  expect((await statementsOf(api, arne, gameId)).you).toEqual({ text: first, version: 1 });
  lose = null;
  // Try again sends the original request: the server takes it as the write it was.
  await voice(a).getByRole('button', { name: 'Try again' }).click();
  await expect(said(a)).toHaveText([`You${second}`]);
  expect((await statementsOf(api, arne, gameId)).you).toEqual({ text: second, version: 2 });

  // A clear whose answer is lost is found by looking too.
  lose = 'reach';
  await voice(a).getByRole('button', { name: 'Clear my statement' }).click();
  await expect(said(a)).toHaveText(['Nobody has written anything at this game.']);
  await expect(voice(a).getByRole('alert')).toHaveCount(0);
  lose = null;
  expect((await statementsOf(api, arne, gameId)).you).toEqual({ text: null, version: 3 });
});

test('the same player in two browsers: the later write is told how the statement stands and is not published; an older request repeated restores nothing', async ({ openContext, api }, testInfo) => {
  test.slow();
  const id = run(testInfo.project.name);
  const [arne, harald] = [await player(api, 'Arne', id), await player(api, 'Harald', id)];
  await connect(api, arne, harald);
  const gameId = await chess(api, arne, harald);
  const laptop = await (await openContext('arne-laptop', arne.identity)).newPage();
  const phone = await (await openContext('arne-phone', arne.identity)).newPage();
  await openTable(laptop, `/#/game/${gameId}`);
  await openTable(phone, `/#/game/${gameId}`);
  await openVoice(laptop);
  await openVoice(phone);

  // Both start writing from nothing. The phone publishes first.
  await voice(laptop).getByRole('button', { name: 'Write a statement…' }).click();
  await editor(laptop).fill(`Fra laptopen ${id.slice(-8)}`);
  const fromPhone = `Fra telefonen ${id.slice(-8)}`;
  // The laptop's request is captured, to be repeated later exactly as it was sent.
  let captured: { url: string; body: string; headers: Record<string, string> } | null = null;
  await laptop.route('**/game-api/games/*/statement*', async (route) => {
    captured ??= { url: route.request().url(), body: route.request().postData() ?? '', headers: await route.request().allHeaders() };
    await route.continue();
  });
  await voice(phone).getByRole('button', { name: 'Write a statement…' }).click();
  await editor(phone).fill(fromPhone);
  await voice(phone).getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(said(phone)).toHaveText([`You${fromPhone}`]);

  // The laptop waits until its page has seen the phone's statement, and publishes then. Its editor
  // was opened on nothing, and that is what it writes against, whatever it has been shown since:
  // it is told what stands and that its words were not published, and the phone's are not written over.
  await expect(said(laptop)).toHaveText([`You${fromPhone}`]);
  await voice(laptop).getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(voice(laptop).getByText(/what you wrote here was not published\. This is how it stands now\./)).toBeVisible();
  await expect(said(laptop)).toHaveText([`You${fromPhone}`]);
  await expect(editor(laptop)).toHaveValue(`Fra laptopen ${id.slice(-8)}`);
  expect((await statementsOf(api, arne, gameId)).you).toEqual({ text: fromPhone, version: 1 });
  expect(JSON.parse(captured!.body)).toMatchObject({ expectedVersion: 0, op: 'publish' });

  // Whatever stands now is replaced and then cleared; the laptop's first request, sent again
  // byte for byte, is refused as stale and brings nothing back.
  const now = await statementsOf(api, arne, gameId);
  await api('POST', `/games/${gameId}/statement${ASKING}`, { credential: arne.credential, data: { requestId: crypto.randomUUID(), expectedVersion: now.you.version, op: 'clear' }, expect: 200 });
  expect(captured).not.toBeNull();
  const repeated = await laptop.request.fetch(captured!.url, { method: 'POST', data: captured!.body, headers: { 'content-type': 'application/json', 'x-device-credential': captured!.headers['x-device-credential'] } });
  expect(repeated.status()).toBe(409);
  expect((await repeated.json()).error.code).toBe('stale_statement');
  expect((await statementsOf(api, arne, gameId)).you).toEqual({ text: null, version: now.you.version + 1 });
  expect((await statementsOf(api, harald, gameId)).others).toEqual([]);
});

test('another player enters in the same browser while a statement is being written: the words are gone, nothing was sent, and each sees only their own side', async ({ openContext, api }, testInfo) => {
  test.slow();
  const id = run(testInfo.project.name);
  const [arne, harald] = [await player(api, 'Arne', id), await player(api, 'Harald', id)];
  await connect(api, arne, harald);
  const gameId = await chess(api, arne, harald);
  await say(api, harald, gameId, `Haralds ord ${id.slice(-8)}`);
  const browser = await openContext('shared', arne.identity);
  const tab = await browser.newPage();
  await openTable(tab, `/#/game/${gameId}`);
  await openVoice(tab);
  await voice(tab).getByRole('button', { name: 'Write a statement…' }).click();
  const draft = `Arnes uferdige ord ${id.slice(-8)}`;
  await editor(tab).fill(draft);

  // In another tab Arne logs out and Harald enters.
  const other = await browser.newPage();
  await openLobby(other);
  await other.getByRole('button', { name: `Your details, ${arne.name}` }).click();
  await other.getByRole('button', { name: 'Log out' }).click();
  await other.getByLabel('Your email').fill(harald.email);
  await other.getByRole('button', { name: 'Continue' }).click();
  await lobbyLoaded(other);

  // The first tab is Harald's now: not on Arne's game page, and Arne's draft is nowhere.
  await tab.bringToFront();
  await lobbyLoaded(tab);
  await expect(tab.locator('body')).not.toContainText(draft);
  expect(await kept(tab)).not.toContain('uferdige');
  // Nothing of it was sent for either of them.
  expect((await statementsOf(api, harald, gameId)).you).toEqual({ text: `Haralds ord ${id.slice(-8)}`, version: 1 });
  expect((await statementsOf(api, harald, gameId)).others).toEqual([]);
  // Opening the same game there shows Harald's side: his own under "You", an empty editor.
  await openTable(tab, `/#/game/${gameId}`);
  await expect(said(tab)).toHaveText([`YouHaralds ord ${id.slice(-8)}`]);
  await voice(tab).getByRole('button', { name: 'Replace my statement…' }).click();
  await expect(editor(tab)).toHaveValue(`Haralds ord ${id.slice(-8)}`);
});

test('a backend that does not say it keeps statements: no area is shown and no request asks for one', async ({ openContext, api }, testInfo) => {
  const id = run(testInfo.project.name);
  const [arne, harald] = [await player(api, 'Arne', id), await player(api, 'Harald', id)];
  await connect(api, arne, harald);
  const gameId = await chess(api, arne, harald);
  await say(api, harald, gameId, `Usett ${id.slice(-8)}`);
  const a = await (await openContext('arne', arne.identity)).newPage();
  // The contract exactly as the backend before #188 (`a5faad9`) answers it: no `statements`.
  await a.route('**/game-api/contract*', (route) =>
    route.fulfill({ json: { contract: { level: 3, challenges: true, yatzyResignation: true, profileDeletion: true, logout: true, wordDuel: true, legacyStarts: 'refused' } } }),
  );
  const asked: string[] = [];
  a.on('request', (request) => asked.push(request.url()));
  await openTable(a, `/#/game/${gameId}`);
  await a.locator('[data-square="e2"]').click();
  await a.locator('[data-square="e4"]').click();
  await expect(a.getByRole('status').first()).toHaveText(/’s move$/);
  await expect(voice(a)).toHaveCount(0);
  await expect(a.locator('body')).not.toContainText('Usett');
  expect(asked.filter((url) => url.includes('/game-api/')).length).toBeGreaterThan(2);
  expect(asked.filter((url) => /statement/i.test(url))).toEqual([]);

  // Once the backend says so, the area is there with what was said.
  await a.unroute('**/game-api/contract*');
  await a.reload();
  await openTable(a);
  await expect(said(a)).toHaveText([`${harald.name}Usett ${id.slice(-8)}`]);
});
