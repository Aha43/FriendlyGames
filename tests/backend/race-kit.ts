// Two requests in a known order, without timing (as in profile-deletion-races.test.ts, #137):
// one runs the real request handler inside a transaction the test holds open, so it has done its
// work and holds its locks but has not committed; the other is sent to the server, and only when
// the database reports it blocked by that transaction is the first committed.
import type { Sql, TransactionSql } from 'postgres';
import { handleRequest } from '../../supabase/functions/game-api/api';
import { call, type ApiResponse } from './client';

export type Send = (method: string, path: string, options?: { credential?: string; body?: unknown }) => Promise<ApiResponse>;

/** The API on a transaction: its own transactions become savepoints, so nothing commits. */
export function apiOn(tx: TransactionSql): Send {
  const database = new Proxy(tx, {
    get: (target, prop) => (prop === 'begin' ? (fn: (t: TransactionSql) => unknown) => target.savepoint(fn) : Reflect.get(target, prop)),
  }) as unknown as Sql;
  return async (method, path, options = {}) => {
    const response = await handleRequest(
      new Request(`http://api.test/functions/v1/game-api${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(options.credential ? { 'x-device-credential': options.credential } : {}) },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
      database,
      { allowedOrigins: null, commit: null },
    );
    return { status: response.status, body: await response.json() };
  };
}

/** The same requests sent to the running server. */
export const send: Send = (method, path, options) => call(method as 'GET', path, options);

export function races(sql: Sql) {
  /** How many sessions the database reports as blocked by `holder`. */
  async function blockedBy(holder: number): Promise<number> {
    const [{ n }] = await sql`select count(*)::int as n from pg_stat_activity b where ${holder}::int = any(pg_blocking_pids(b.pid))`;
    return n;
  }
  async function waitsFor(holder: number) {
    for (let i = 0; i < 400; i++) {
      if ((await blockedBy(holder)) >= 1) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('Expected the second request to wait for the open transaction');
  }

  /**
   * `first` runs to its end inside an open transaction; `second` is sent and must be waiting for
   * it before it commits. Returns both answers, in that order.
   */
  return async function firstThen(first: (api: Send) => Promise<ApiResponse>, second: () => Promise<ApiResponse>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let report!: (value: { pid: number; answer: ApiResponse }) => void;
    let fail!: (error: unknown) => void;
    const ready = new Promise<{ pid: number; answer: ApiResponse }>((resolve, reject) => ((report = resolve), (fail = reject)));
    const open = sql.begin(async (tx) => {
      try {
        const [{ pid }] = await tx`select pg_backend_pid() as pid`;
        report({ pid: pid as number, answer: await first(apiOn(tx)) });
      } catch (error) {
        fail(error);
        throw error;
      }
      await gate;
    });
    try {
      const { pid, answer } = await ready;
      const pending = second();
      await waitsFor(pid);
      release();
      await open;
      return [answer, await pending] as const;
    } finally {
      release();
      await open.catch(() => undefined);
    }
  };
}
