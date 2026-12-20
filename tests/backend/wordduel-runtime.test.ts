// Word duel rules proof (#175) in the real Supabase Edge runtime: the local stack serves
// supabase/functions/wordduel-proof, which runs the shared fixtures under Deno, where the
// secret words will be normalized and compared. CI's backend job (real Supabase) is the
// authoritative run. A workspace whose stand-in backend has no Edge runtime may set
// FG_NO_EDGE_RUNTIME=1 and must say so; CI never sets it.
import { describe, expect, it } from 'vitest';
import { runSelfCheck } from '../../supabase/functions/_shared/wordduel/fixtures';
import { API_URL } from './client';

const PROOF_URL = API_URL.replace(/\/game-api\/?$/, '/wordduel-proof');

describe.skipIf(process.env.FG_NO_EDGE_RUNTIME === '1')('Word duel rules in the Edge runtime', () => {
  it('passes every fixture under the Edge runtime’s Deno, as it does here under Node', async () => {
    const response = await fetch(PROOF_URL);
    const body = await response.json();
    expect(body.failures).toEqual([]);
    expect(response.status).toBe(200);
    expect(body.checks).toBe(5);
    expect(body.runtime.deno).toMatch(/(^|Deno v)2\.\d+/);
    // The same tables, the same count, in this runtime.
    expect(runSelfCheck()).toEqual({ checks: body.checks, failures: [] });
  });
});
