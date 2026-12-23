import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { BallStore } from '../server/ballStore.ts';
import { scriptFor } from '../server/matchScript.ts';
import { assertNoGaps, db, launch, troubledDb, until, watch } from './helpers.ts';

test('a returning fan gets every missed ball before the live ones', async (t) => {
  const server = await launch(t, 20);
  const before = await watch(t, server);
  await until(() => before.balls.length >= 3, 'three balls');
  before.socket.terminate();
  const seen = before.balls.at(-1)!.seq;
  await sleep(300);

  const back = await watch(t, server, `&since=${seen}`);
  await until(() => back.balls.length >= 30, 'the replay and then live balls');
  assertNoGaps(back.balls, seen + 1);
});

test('fans who join while balls are being bowled still get each one exactly once', async (t) => {
  // A ball about every 2 ms, so every one of these fans joins in the middle of the action.
  const server = await launch(t, 1);
  const fans = await Promise.all(
    Array.from({ length: 50 }, async (_, index) => {
      await sleep(index * 3);
      return watch(t, server, '&since=0');
    }),
  );
  const newest = Math.max(...fans.map((fan) => fan.balls.at(-1)?.seq ?? 0));
  await until(() => fans.every((fan) => fan.balls.at(-1)!.seq >= newest + 20), 'everyone to catch up');
  for (const fan of fans) assertNoGaps(fan.balls, 1);
});

test('a fan asking for everything gets both whole matches, the longest replay there is', async (t) => {
  const store = new BallStore(db);
  const both = [...scriptFor(0).deliveries.map((d) => [0, d] as const), ...scriptFor(1).deliveries.map((d) => [1, d] as const)];
  const at = new Date().toISOString(); // so the next ball is a minute away
  for (const [index, [loop, delivery]] of both.entries()) {
    await store.insert({ type: 'ball', matchId: 'demo', seq: index + 1, loop, at, ...delivery });
  }
  const fan = await watch(t, await launch(t, 60_000), '&since=0');
  await until(() => fan.balls.length === both.length, `all ${both.length} balls`);
  assertNoGaps(fan.balls, 1);
});

test('a fan who gives no `since` gets live balls only', async (t) => {
  const server = await launch(t, 20);
  await sleep(300);
  const fan = await watch(t, server);
  await until(() => fan.balls.length >= 3, 'three balls');
  assert.ok(fan.balls[0]!.seq > 5, `the first ball was ${fan.balls[0]!.seq}`);
});

test('a fan is not sent a ball they already have from another server', async (t) => {
  const server = await launch(t, 50);
  const local = await watch(t, server);
  await until(() => local.balls.length >= 1, 'a ball');
  const ahead = local.balls.at(-1)!.seq + 3;
  const fan = await watch(t, server, `&since=${ahead}`);
  await until(() => fan.balls.length >= 2, 'two balls');
  assertNoGaps(fan.balls, ahead + 1);
});

test('a fan whose phone has gone silent is dropped, and the others stay', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const server = await launch(t, 20);
  const here = await watch(t, server);
  const gone = await watch(t, server, '', { autoPong: false });
  let dropped = false;
  gone.socket.on('close', () => (dropped = true));

  t.mock.timers.tick(30_000); // the server pings everyone
  await sleep(300);
  t.mock.timers.tick(30_000); // and drops whoever didn't answer
  await until(() => dropped, 'the silent fan to be dropped');
  const count = here.balls.length;
  await until(() => here.balls.length > count + 2, 'more balls for the other fan');
});

test('a fan who sends more than the size limit is cut off, and everyone else carries on', async (t) => {
  const server = await launch(t, 20);
  const others = await watch(t, server);
  const rude = await watch(t, server);
  let code: number | undefined;
  rude.socket.on('close', (closeCode) => (code = closeCode));
  rude.socket.send('x'.repeat(2_000));
  await until(() => code !== undefined, 'the fan to be cut off');
  assert.equal(code, 1009); // "message too big"
  const count = others.balls.length;
  await until(() => others.balls.length > count + 2, 'more balls for the others');
});

test('stopping tells each fan the server is restarting', async (t) => {
  const server = await launch(t, 20);
  const fan = await watch(t, server);
  void server.stop();
  const [code] = await once(fan.socket, 'close');
  assert.equal(code, 1001);
});

test('stopping closes every connection within seconds, and turns away anyone still joining', async (t) => {
  const server = await launch(t, 20);
  // A phone that has lost signal never answers the server's goodbye.
  const silent = await watch(t, server);
  silent.socket.pause();
  // A browser halfway through asking to join when the server starts stopping.
  const late = connect(server.port);
  t.after(() => late.destroy());
  await once(late, 'connect');
  late.write('GET /ws?matchId=demo HTTP/1.1\r\nHost: localhost\r\n');
  let answer = '';
  late.on('data', (chunk) => (answer += chunk));

  const startedAt = Date.now();
  const stopping = server.stop();
  await sleep(200);
  late.write('Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  await Promise.race([stopping, sleep(5_000, undefined, { ref: false })]);
  assert.ok(Date.now() - startedAt < 3_000, `stopping took ${Date.now() - startedAt} ms`);
  assert.match(answer, /^HTTP\/1.1 503/);
});

test('stopping tells fans at once, while slow follow-up work is still finishing', async (t) => {
  // Scoring predictions runs after every ball. Here its first query takes 1.5 s.
  const slowScoring = troubledDb(async (run, sql) => {
    if (sql.includes('SELECT DISTINCT match_loop')) await sleep(1_500);
    return run();
  });
  const server = await launch(t, 20, slowScoring);
  const fan = await watch(t, server);
  await until(() => fan.balls.length >= 3, 'a few balls');

  const startedAt = Date.now();
  void server.stop();
  await once(fan.socket, 'close');
  assert.ok(Date.now() - startedAt < 500, `the goodbye took ${Date.now() - startedAt} ms`);
});
