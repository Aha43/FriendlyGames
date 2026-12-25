// The real v0.9.0 site (built from the release commit) against this backend (#190): what a tab
// that was never reloaded does once chess games carry the grace setting. It has never heard of
// it. Throwaway players on the local stack only.
//
// The released page is sent one more field with every chess game and challenge. It reads them
// as before, sends its moves at once whatever the setting, accepts an "off" challenge without
// being shown the setting, and asks for a rematch without naming one: the rematch is "off" all
// the same, because the database decides.
import postgres from 'postgres';
import { API_URL, expect, openLobby, openTable, test, uniqueName } from '../../e2e/fixtures';

const DB_URL = process.env.FG_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:56322/postgres';
for (const address of [API_URL, DB_URL]) {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address).hostname)) throw new Error('The v0.9.0 compatibility check only runs against a local backend.');
}
const sql = postgres(DB_URL, { max: 1, onnotice: () => {} });
test.afterAll(async () => {
  await sql.end();
});

/** What the v0.9.0 site declares on every request; a newer site declares the same and names the setting. */
const V09 = '?types=chess,chess960,yatzy,wordduel&contract=3';

type Api = (method: 'GET' | 'POST' | 'DELETE', path: string, options?: { credential?: string; data?: unknown; expect?: number }) => Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Player {
  name: string;
  identity: { playerId: string; displayName: string; credential: string };
}
async function enter(api: Api, base: string, run: string): Promise<Player> {
  const displayName = uniqueName(base);
  const entered = await api('POST', '/players', { data: { email: `${base.toLowerCase()}-${run}@example.test`, displayName }, expect: 201 });
  return { name: displayName, identity: { playerId: entered.player.id, displayName, credential: entered.deviceCredential } };
}
/** A challenge without Undo before sending, made the way a newer site would. */
const challengeOff = (api: Api, host: Player, guest: Player, type: string) =>
  api('POST', `/challenges${V09}`, { credential: host.identity.credential, data: { requestId: crypto.randomUUID(), type, friendPlayerId: guest.identity.playerId, moveGrace: false }, expect: 201 });
const settingOf = async (gameId: string) => (await sql`select move_grace from games where id = ${gameId}`)[0]?.move_grace as boolean | undefined;

test('v0.9.0 beside the grace setting: it reads and plays an "off" game, sends its move at once, accepts an "off" challenge unseen, and its rematch stays "off"', async ({ openContext, api }) => {
  test.slow();
  const run = `${Date.now()}`;
  const [arne, harald] = [await enter(api, 'Arne', run), await enter(api, 'Harald', run)];
  const link = await api('POST', '/friend-invitations', { credential: arne.identity.credential, data: { requestId: crypto.randomUUID() }, expect: 201 });
  await api('POST', '/friend-invitations/accept', { credential: harald.identity.credential, data: { token: link.invitation.token }, expect: 200 });

  // An "off" game Arne hosts (White), and an "off" challenge from Harald waiting for Arne.
  const made = await challengeOff(api, arne, harald, 'chess');
  const playing = (await api('POST', `/challenges/${made.challenge.id}/accept${V09}`, { credential: harald.identity.credential, expect: 200 })).game;
  expect([playing.moveGrace, await settingOf(playing.id)]).toEqual([false, false]);
  const offered = await challengeOff(api, harald, arne, 'chess960');
  expect(offered.challenge.moveGrace).toBe(false);

  const page = await (await openContext('arne', arne.identity)).newPage();
  const answers: string[] = [];
  page.on('response', (response) => {
    if (!new URL(response.url()).pathname.includes('/game-api/') || response.request().method() === 'OPTIONS') return;
    void response.text().then(
      (body) => answers.push(body),
      () => undefined,
    );
  });
  await openLobby(page);
  // This is the released site.
  await expect(page.getByRole('contentinfo')).toContainText('v0.9.0 · Build eae2510');
  // It is shown the challenge as it always was, with nothing about the setting.
  const forMe = page.locator('ul.challenges[aria-label="Challenges to answer"]');
  await expect(forMe.getByText(`${harald.name} challenges you to Fischer Random`)).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/undo/i);

  // Its game opens and plays: the move is with the server at once, whatever the setting says.
  await openTable(page, `/#/game/${playing.id}`);
  await page.locator('[data-square="e2"]').click();
  await page.locator('[data-square="e4"]').click();
  await expect(page.locator('[data-square="e4"]')).toHaveAccessibleName('e4, white pawn');
  await expect.poll(async () => (await api('GET', `/games/${playing.id}${V09}`, { credential: harald.identity.credential, expect: 200 })).game.moveCount, { timeout: 4_000 }).toBe(1);
  await expect(page.locator('main')).not.toContainText(/undo/i);

  // It accepts the "off" challenge without seeing the setting; the game is "off".
  await openLobby(page);
  await forMe.getByRole('button', { name: 'Accept' }).click();
  await openTable(page);
  const second = (await sql`select game_id from challenges where id = ${offered.challenge.id}`)[0].game_id as string;
  expect(second).toBeTruthy();
  expect(await settingOf(second)).toBe(false);

  // The first game ends; the released page asks for the rematch, naming no setting.
  const now = await api('GET', `/games/${playing.id}${V09}`, { credential: harald.identity.credential, expect: 200 });
  await api('POST', `/games/${playing.id}/actions${V09}`, { credential: harald.identity.credential, data: { requestId: crypto.randomUUID(), expectedRevision: now.game.revision, action: { type: 'resign' } }, expect: 200 });
  await openTable(page, `/#/game/${playing.id}`);
  await page.getByRole('button', { name: /^Play again/ }).click();
  await expect(page.getByRole('list', { name: 'Rematch' }).getByText(`Your Chess challenge to ${harald.name}`)).toBeVisible();
  const [rematch] = await sql`select id, options from challenges where rematch_source = ${playing.id}`;
  expect(rematch.options).toEqual({ via: 'rematch', grace: false });
  // Harald, on a newer site, sees the setting before accepting; the game that starts is "off".
  expect((await api('GET', `/challenges/${rematch.id}${V09}`, { credential: harald.identity.credential, expect: 200 })).challenge.moveGrace).toBe(false);
  const again = (await api('POST', `/challenges/${rematch.id}/accept${V09}`, { credential: harald.identity.credential, expect: 200 })).game;
  expect([again.moveGrace, await settingOf(again.id)]).toEqual([false, false]);
  await expect(page.getByRole('link', { name: 'Go to the rematch' })).toBeVisible({ timeout: 30_000 });

  // The page was sent the setting with what it read, and showed nothing broken for it.
  expect(answers.some((body) => body.includes('"moveGrace":false'))).toBe(true);
  await expect(page.locator('main')).not.toContainText(/needs a newer version|something went wrong/i);
});
