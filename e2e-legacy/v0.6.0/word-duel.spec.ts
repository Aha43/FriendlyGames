// The real v0.6.0 site (built from the release commit) against this backend (#176): what a tab
// that was never reloaded shows once Word duels exist. It knows nothing of challenges either:
// the duels are made through the API as a site that knows them would. Throwaway players on the
// local stack only.
import { API_URL, expect, openTable, test, uniqueName } from '../../e2e/fixtures';
import { openLobby } from './old-site';

if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(API_URL).hostname)) throw new Error('This check only runs against a local backend.');

const OLD = '?types=chess,chess960,yatzy';
const DUEL = '?types=chess,chess960,yatzy,wordduel&contract=3';
const UPDATE = 'This game needs a newer version of FriendlyGames. Reload the page to update.';
const LEAK = /wordduel|word duel|QUILT|FJORD|WHISK|KNACK|GLYPH/i;

test('v0.6.0 beside Word duels: left out of its lists and history, answered with "reload" when opened, while its chess plays on', async ({ openContext, api }) => {
  test.slow();
  const run = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const enter = async (base: string) => {
    const displayName = uniqueName(base);
    const email = `${base.toLowerCase()}-${run}@example.test`;
    const entered = await api('POST', '/players', { data: { email, displayName }, expect: 201 });
    return { name: displayName, email, id: entered.player.id as string, identity: { playerId: entered.player.id as string, displayName, credential: entered.deviceCredential as string } };
  };
  const [arne, harald] = [await enter('Arne'), await enter('Harald')];
  // A chess game as v0.6.0 starts one: Arne plays White.
  const chess = await api('POST', `/games${OLD}`, { credential: arne.identity.credential, data: { friendEmail: harald.email }, expect: 201 });
  await api('POST', `/invitations/redeem${OLD}`, { credential: harald.identity.credential, data: { token: chess.invitation.token }, expect: 200 });
  const act = (who: typeof arne, gameId: string, action: Record<string, unknown>) =>
    api('POST', `/games/${gameId}/actions${DUEL}`, { credential: who.identity.credential, data: { requestId: crypto.randomUUID(), action }, expect: 200 });
  const duel = async (words: [string, string]) => {
    const made = await api('POST', `/challenges${DUEL}`, { credential: arne.identity.credential, data: { requestId: crypto.randomUUID(), type: 'wordduel', language: 'en', friendPlayerId: harald.id }, expect: 201 });
    const id = (await api('POST', `/challenges/${made.challenge.id}/accept${DUEL}`, { credential: harald.identity.credential, expect: 200 })).game.id as string;
    await act(arne, id, { type: 'word', word: words[0] });
    await act(harald, id, { type: 'word', word: words[1] });
    return id;
  };
  const running = await duel(['QUILT', 'FJORD']);
  await act(arne, running, { type: 'guess', word: 'WHISK', attempt: 1 });
  const finished = await duel(['KNACK', 'GLYPH']);
  await act(harald, finished, { type: 'resign' });

  const page = await (await openContext('arne', arne.identity)).newPage();
  const answers: string[] = [];
  page.on('response', (response) => {
    if (!response.url().includes('/game-api/') || response.request().method() === 'OPTIONS') return;
    void response.text().then(
      (body) => answers.push(body),
      () => undefined,
    );
  });
  await openLobby(page);
  await expect(page.getByRole('contentinfo')).toContainText('Build b145194');
  // Its one chess game; neither duel, in progress or in its history.
  await expect(page.getByRole('list', { name: 'Games in progress' }).getByRole('link')).toHaveCount(1);
  for (const id of [running, finished]) await expect(page.locator(`a[href="#/game/${id}"]`)).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(LEAK);

  // Opened directly: the reload message as written, and nothing of the game.
  for (const id of [running, finished]) {
    await page.goto(`/#/game/${id}`);
    await expect(page.getByText(UPDATE)).toBeVisible();
    await expect(page.locator('main')).not.toContainText(LEAK);
  }
  // Its chess game plays on.
  await openTable(page, `/#/game/${chess.game.id}`);
  await page.locator('[data-square="e2"]').click();
  await page.locator('[data-square="e4"]').click();
  await expect(page.locator('[data-square="e4"]')).toHaveAccessibleName('e4, white pawn');
  await expect.poll(async () => (await api('GET', `/games/${chess.game.id}${OLD}`, { credential: harald.identity.credential, expect: 200 })).game.moveCount).toBe(1);

  expect(answers.length).toBeGreaterThan(5);
  for (const body of answers) expect(body).not.toMatch(LEAK);
  // The duel is as it was: the old tab changed nothing of it.
  expect((await api('GET', `/games/${running}${DUEL}`, { credential: harald.identity.credential, expect: 200 })).game).toMatchObject({ status: 'active', moveCount: 0, wordduel: { phase: 'playing', opponent: { status: 'playing' } } });
});
