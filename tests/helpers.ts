// Runs the real server on an in-memory database. Starting that database takes a few
// seconds, so each test file opens one and empties it between tests. Everything a test
// opens is closed when the test ends, even if it fails.
import assert from 'node:assert/strict';
import { after, beforeEach, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { openDb, type Db } from '../server/db.ts';
import { startServer } from '../server/startServer.ts';
import type { Ball } from '../shared/cricket.ts';

export const db = await openDb(undefined);
beforeEach(() => db.query('DELETE FROM balls'));
after(() => db.close());

export type Server = Awaited<ReturnType<typeof startServer>>;

export async function launch(t: TestContext, ballIntervalMs: number, database: Db = db): Promise<Server> {
  const server = await startServer({ db: database, port: 0, ballIntervalMs });
  t.after(() => server.stop());
  return server;
}

/** The test database, except that `around` can delay a query or make it fail. */
export function troubledDb(around: <Row>(run: () => Promise<Row[]>, sql: string, params: unknown[]) => Promise<Row[]>): Db {
  return {
    query: <Row>(sql: string, params: unknown[] = []) => around(() => db.query<Row>(sql, params), sql, params),
    close: () => db.close(),
  };
}

/** Join as a fan and collect every ball. `query` is added to the URL, such as "&since=4". */
export async function watch(t: TestContext, server: Server, query = '', options = {}) {
  const balls: Ball[] = [];
  const socket = new WebSocket(`ws://localhost:${server.port}/ws?matchId=demo${query}`, options);
  t.after(() => socket.terminate());
  socket.on('message', (data) => balls.push(JSON.parse(String(data)) as Ball));
  await new Promise((resolve, reject) => socket.once('open', resolve).once('error', reject));
  return { balls, socket };
}

export async function get(server: Server, path: string) {
  const response = await fetch(`http://localhost:${server.port}${path}`);
  return { status: response.status, body: await response.json() };
}

export async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
    await sleep(5);
  }
}

/** Every seq from `first` upwards, in order, with none missing and none repeated. */
export function assertNoGaps(balls: Ball[], first: number): void {
  assert.ok(balls.length > 0, 'expected some balls, got none');
  assert.deepEqual(balls.map((ball) => ball.seq), balls.map((_, index) => first + index));
}
