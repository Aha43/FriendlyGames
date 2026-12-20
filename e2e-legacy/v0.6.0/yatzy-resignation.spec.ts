// The real v0.6.0 site (built from the release commit) against this backend (#135): what a tab
// that was never reloaded shows of a Yatzy table once a player has resigned from it. It must
// never draw that table with a turn or a ranking it would get wrong. Throwaway players on the
// local stack only; resignations are made through the API as a site that knows them would.
import { API_URL, expect, openTable, test, uniqueName } from '../../e2e/fixtures';
import { openLobby } from './old-site';

if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(API_URL).hostname)) throw new Error('This check only runs against a local backend.');

const OLD = '?types=chess,chess960,yatzy';
const NEW = `${OLD}&contract=3`;
const UPDATE = 'This game needs a newer version of FriendlyGames. Reload the page to update.';

test('v0.6.0 and a Yatzy table with a resigned seat: left out of its lists and results, answered with "reload" when opened, while other tables play on', async ({
  openContext,
  api,
}) => {
  test.slow();
  const run = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const enter = async (base: string) => {
    const displayName = uniqueName(base);
    const email = `${base.toLowerCase()}-${run}@example.test`;
    const entered = await api('POST', '/players', { data: { email, displayName }, expect: 201 });
    return { name: displayName, email, id: entered.player.id as string, identity: { playerId: entered.player.id as string, displayName, credential: entered.deviceCredential as string } };
  };
  const [arne, harald, ingrid] = [await enter('Arne'), await enter('Harald'), await enter('Ingrid')];
  for (const guest of [harald, ingrid]) {
    const chess = await api('POST', `/games${OLD}`, { credential: arne.identity.credential, data: { friendEmail: guest.email }, expect: 201 });
    await api('POST', `/invitations/redeem${OLD}`, { credential: guest.identity.credential, data: { token: chess.invitation.token }, expect: 200 });
  }
  const seat = async (mode: string) =>
    (await api('POST', `/games${OLD}`, { credential: arne.identity.credential, data: { type: 'yatzy', mode, friendPlayerIds: [harald.id, ingrid.id] }, expect: 201 })).game;
  const act = (who: typeof arne, gameId: string, revision: number, action: unknown, query = NEW, expected = 200) =>
    api('POST', `/games/${gameId}/actions${query}`, { credential: who.identity.credential, data: { requestId: crypto.randomUUID(), expectedRevision: revision, action }, expect: expected });

  // Three tables: one nobody resigns from, one that someone will leave while Arne's old tab has
  // it open, and one already ended by resignation.
  const plain = await seat('free');
  const watched = await seat('forced');
  const ended = await seat('free');
  await act(harald, ended.id, 0, { type: 'resign' });
  await act(ingrid, ended.id, 1, { type: 'resign' });

  const page = await (await openContext('arne', arne.identity)).newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.name));
  await openLobby(page);
  await expect(page.getByRole('contentinfo')).toContainText('Build b145194');
  const inProgress = page.getByRole('list', { name: 'Games in progress' });
  // Two chess games and the two tables without a resignation; the ended table is in no list.
  await expect(inProgress.getByRole('link')).toHaveCount(4);
  await expect(page.locator(`a[href="#/game/${ended.id}"]`)).toHaveCount(0);
  // It is not among the finished Yatzy tables either: no ranking is shown for it at all.
  await expect(page.getByText('Looking for your games…')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Chess history' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Yatzy results' })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Finished Yatzy tables' })).toHaveCount(0);

  // Opened directly (an old bookmark, the address bar): the reload message, no board.
  await page.goto(`/#/game/${ended.id}`);
  await expect(page.getByText(UPDATE)).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Throw/ })).toHaveCount(0);

  // Arne has the watched table open and it is his turn. Ingrid resigns elsewhere.
  await openTable(page, `/#/game/${watched.id}`);
  await expect(page.getByRole('status')).toHaveText('Your turn: throw the dice');
  await act(ingrid, watched.id, 0, { type: 'resign' });
  // The old tab cannot throw into a table it would misread: the server refuses and says why.
  await page.getByRole('button', { name: /^Throw/ }).click();
  await expect(page.getByText(UPDATE)).toBeVisible();
  const row = (await api('GET', `/games/${watched.id}${NEW}`, { credential: harald.identity.credential, expect: 200 })).game;
  expect(row).toMatchObject({ revision: 1, turn: 'p1', schemaVersion: 2 });
  expect(row.yatzy.turn.throws).toBe(0);
  // After a reload of that address it is the same message, and the lobby no longer lists it.
  await page.reload();
  await expect(page.getByText(UPDATE)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Throw/ })).toHaveCount(0);
  await openLobby(page);
  await expect(inProgress.getByRole('link')).toHaveCount(3);
  await expect(page.locator(`a[href="#/game/${watched.id}"]`)).toHaveCount(0);

  // The table nobody resigned from is played in the old tab as always.
  await openTable(page, `/#/game/${plain.id}`);
  await page.getByRole('button', { name: /^Throw/ }).click();
  await expect.poll(async () => (await api('GET', `/games/${plain.id}${OLD}`, { credential: harald.identity.credential, expect: 200 })).game.yatzy.turn.throws).toBe(1);
  expect(errors).toEqual([]);

  // Meanwhile the players on a current site carry on at the watched table.
  await act(arne, watched.id, 1, { type: 'throw', keep: [] });
  expect((await act(arne, watched.id, 2, { type: 'score', row: 'ones' })).game).toMatchObject({ turn: 'p2', status: 'active' });
});
