// Runs the real server on an in-memory database. Starting that database takes a few
// seconds, so each test file opens one and empties it between tests. Everything a test
// opens is closed when the test ends, even if it fails.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, beforeEach, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket } from 'ws';
import type { MatchAi } from '../server/ai/types.ts';
import { openDb, type Db } from '../server/db.ts';
import { startServer } from '../server/startServer.ts';
import type { Ball } from '../shared/cricket.ts';

export const db = await openDb(undefined);
beforeEach(() => db.query('TRUNCATE balls, users, predictions, chat_messages, ai_texts RESTART IDENTITY CASCADE'));
after(() => db.close());

export type Server = Awaited<ReturnType<typeof startServer>>;

/** The admin account every test server creates. */
export const ADMIN = { email: 'admin@example.com', password: 'admin-password-for-tests' };

export async function launch(t: TestContext, ballIntervalMs: number, database: Db = db, ai: MatchAi | null = null): Promise<Server> {
  const server = await startServer({ db: database, port: 0, ballIntervalMs, authSecret: 'a-secret-only-the-tests-use', admin: ADMIN, ai });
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

export async function get(server: Server, path: string, token?: string) {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const response = await fetch(`http://localhost:${server.port}${path}`, { headers });
  return { status: response.status, body: await response.json() };
}

export async function post(server: Server, path: string, body: unknown, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`http://localhost:${server.port}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

/** Sign up a new fan with an email nobody else has. */
export async function signUp(server: Server, name = 'Test Fan'): Promise<{ token: string; user: { id: number; name: string } }> {
  const { status, body } = await post(server, '/api/auth/signup', { email: `${randomUUID()}@example.com`, password: 'a-good-password', name });
  assert.equal(status, 201);
  return body;
}

export async function adminToken(server: Server): Promise<string> {
  const { status, body } = await post(server, '/api/auth/login', ADMIN);
  assert.equal(status, 200);
  return body.token;
}

export async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`);
    await sleep(5);
  }
}

/** Every seq from `first` upwards, in order, with none missing and none repeated. */
export function assertNoGaps(balls: Ball[], first: number): void {
  assert.ok(balls.length > 0, 'expected some balls, got none');
  assert.deepEqual(balls.map((ball) => ball.seq), balls.map((_, index) => first + index));
}
