// Word duel rules proof (#175) inside the Supabase Edge runtime. Served only by the local stack
// (`supabase start`, also in CI, where tests/backend/wordduel-runtime.test.ts calls it). It is
// never deployed: scripts/deploy-backend.sh deploys game-api alone. It plays no game and stores
// nothing: it runs the fixture tables and says whether they hold here. What can differ between
// runtimes is Unicode (normalization, white space, case), and this is the runtime in which the
// secret words will be normalized and compared.
import { runSelfCheck } from '../_shared/wordduel/fixtures.ts';

Deno.serve(() => {
  const started = performance.now();
  const result = runSelfCheck();
  const body = {
    ...result,
    runtime: { deno: Deno.version?.deno ?? null, v8: Deno.version?.v8 ?? null },
    ms: Math.round(performance.now() - started),
  };
  return new Response(JSON.stringify(body), {
    status: result.failures.length === 0 ? 200 : 500,
    headers: { 'Content-Type': 'application/json' },
  });
});
