import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { BallStore } from '../server/ballStore.ts';
import { scriptFor } from '../server/matchScript.ts';
import type { Ball } from '../shared/cricket.ts';
import { adminToken, assertNoGaps, db, get, launch, post, troubledDb, until, watch } from './helpers.ts';

/** From seq 1, the balls have to be the first match's script, in order. */
function assertFollowsScript(balls: Ball[]): void {
  assertNoGaps(balls, 1);
  const script = scriptFor(0).deliveries;
  balls.forEach((ball, index) => assert.deepEqual(ball.score, script[index]!.score));
}

test('matches follow each other without a pause, and only the last two are kept', async (t) => {
  const server = await launch(t, 1);
  const fan = await watch(t, server, '&since=0');
  await until(() => fan.balls.at(-1)?.loop === 2 && fan.balls.at(-1)!.over >= 1, 'the third match');
  assertNoGaps(fan.balls, 1);
  const [first, second] = [scriptFor(0).deliveries.length, scriptFor(1).deliveries.length];
  assert.deepEqual(fan.balls.slice(first, first + second).map((ball) => ball.score), scriptFor(1).deliveries.map((ball) => ball.score));

  const { balls } = (await get(server, '/api/matches/demo/balls')).body;
  assertNoGaps(balls, first + 1);
  assert.equal((await new BallStore(db).ballsAfter('demo', 0))[0]!.seq, first + 1);
});

test('a restarted server carries on from the next ball', async (t) => {
  const firstRun = await launch(t, 10);
  await sleep(300);
  await firstRun.stop();
  const stoppedAt = (await new BallStore(db).ballsAfter('demo', 0)).length;

  const fan = await watch(t, await launch(t, 10), '&since=0');
  await until(() => fan.balls.length >= stoppedAt + 5, 'balls after the restart');
  assertFollowsScript(fan.balls);
});

test('two servers running side by side agree on every ball', async (t) => {
  // A slow connection to the database gives them every chance to get in each other's way.
  const slow = troubledDb(async (run) => {
    await sleep(5);
    const rows = await run();
    await sleep(5);
    return rows;
  });
  const servers = await Promise.all([launch(t, 20, slow), launch(t, 20, slow)]);
  const fans = await Promise.all(servers.map((server) => watch(t, server, '&since=0')));
  await until(() => fans.every((fan) => fan.balls.length >= 60), 'both servers to send 60 balls');
  for (const fan of fans) assertFollowsScript(fan.balls);
  assert.deepEqual(fans[0]!.balls.slice(0, 60), fans[1]!.balls.slice(0, 60));
});

test('during a deploy, fans of the server that loses each race are not sent balls late', async (t) => {
  const first = await launch(t, 300);
  await sleep(150); // the new server starts halfway between two balls
  const second = await launch(t, 300);
  const sentAt = [new Map<number, number>(), new Map<number, number>()];
  for (const [index, server] of [first, second].entries()) {
    const fan = await watch(t, server);
    fan.socket.on('message', (data) => sentAt[index]!.set(JSON.parse(String(data)).seq, Date.now()));
  }
  await until(() => sentAt[1]!.size >= 5, 'five balls on the new server');
  const lags = [...sentAt[1]!].filter(([seq]) => sentAt[0]!.has(seq)).map(([seq, at]) => Math.abs(at - sentAt[0]!.get(seq)!));
  assert.ok(lags.length >= 4 && Math.max(...lags) < 75, `lags: ${lags.join(', ')} ms`);
});

test('a slow save does not push the next ball back', async (t) => {
  const slowSaves = troubledDb(async (run, sql) => {
    if (sql.includes('INSERT INTO balls')) await sleep(100);
    return run();
  });
  const fan = await watch(t, await launch(t, 200, slowSaves));
  const arrivals: number[] = [];
  fan.socket.on('message', () => arrivals.push(Date.now()));
  await until(() => arrivals.length >= 6, 'six balls');
  const gaps = arrivals.slice(1).map((time, i) => time - arrivals[i]!);
  const average = gaps.reduce((a, b) => a + b) / gaps.length;
  assert.ok(average < 250, `a ball every ${average} ms`);
});

test('a last ball stamped in the future (the clock moved back) does not stall the match', async (t) => {
  const future = new Date(Date.now() + 60_000).toISOString();
  await new BallStore(db).insert({ type: 'ball', matchId: 'demo', seq: 1, loop: 0, at: future, ...scriptFor(0).deliveries[0]! });
  const fan = await watch(t, await launch(t, 100), '&since=1');
  await until(() => fan.balls.length >= 1, 'the next ball');
  assert.equal(fan.balls[0]!.seq, 2);
});

test('a database that keeps failing is tried a few times a second, not flat out', async (t) => {
  t.mock.method(console, 'error', () => {});
  let tries = 0;
  const broken = troubledDb(async (run, sql) => {
    if (!sql.includes('INSERT INTO balls')) return run();
    tries += 1;
    throw new Error('the database is down');
  });
  await launch(t, 20, broken);
  await sleep(1_000);
  assert.ok(tries <= 8, `${tries} tries in a second`);
});

test('a failed save never skips a ball or bowls one twice', async (t) => {
  t.mock.method(console, 'error', () => {});
  const troubles = ['not saved', 'saved, but we never heard', 'and we could not look it up'];
  const flaky = troubledDb(async (run, sql, params) => {
    const saving = sql.includes('INSERT INTO balls');
    if (saving && params[1] === 4 && troubles[0] === 'not saved') throw new Error(troubles.shift());
    if (saving && params[1] === 7 && troubles[0] === 'saved, but we never heard') {
      await run();
      throw new Error(troubles.shift());
    }
    if (sql.startsWith('SELECT data') && params[1] === 6 && troubles.length === 1) throw new Error(troubles.shift());
    return run();
  });
  const fan = await watch(t, await launch(t, 20, flaky), '&since=0');
  await until(() => fan.balls.length >= 12, 'twelve balls');
  assertFollowsScript(fan.balls);
  assert.deepEqual(troubles, []);
});

test('a match is cut short if a new version of the code has changed its script', async (t) => {
  const old = { ...scriptFor(0).deliveries[0]!, score: { runs: 99, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 594 } };
  await new BallStore(db).insert({ type: 'ball', matchId: 'demo', seq: 1, loop: 0, at: new Date().toISOString(), ...old });
  const fan = await watch(t, await launch(t, 20), '&since=0');
  await until(() => fan.balls.length >= 5, 'five balls');
  assertNoGaps(fan.balls, 1);
  assert.deepEqual(fan.balls.slice(0, 5).map((ball) => ball.loop), [0, 1, 1, 1, 1]);
  assert.deepEqual(fan.balls[1]!.score, scriptFor(1).deliveries[0]!.score);
});

test('balls bowled by an admin and by the timer never clash', async (t) => {
  const server = await launch(t, 5);
  const fan = await watch(t, server, '&since=0');
  const admin = await adminToken(server);
  // Five requests at once, while the timer keeps bowling every 5 ms.
  const answers = await Promise.all([1, 2, 3, 4, 5].map(() => post(server, '/api/matches/demo/simulate', { balls: 20 }, admin)));
  assert.deepEqual(answers.map((answer) => answer.status), [200, 200, 200, 200, 200]);
  const bowled = answers.flatMap((answer) => answer.body.balls.map((ball: Ball) => ball.seq));
  assert.equal(new Set(bowled).size, 100, 'every admin ball has its own seq');

  await until(() => fan.balls.length >= 150, '150 balls');
  assertNoGaps(fan.balls, 1);
  const rows = await db.query<{ seq: number }>('SELECT seq FROM balls ORDER BY seq');
  assertNoGaps(rows as Ball[], fan.balls[0]!.seq);
});

test('after an admin bowls, the next timed ball still comes a full interval later', async (t) => {
  const server = await launch(t, 600);
  const admin = await adminToken(server);
  const fan = await watch(t, server, '&since=0');
  await until(() => fan.balls.length === 1, 'the first ball');

  await post(server, '/api/matches/demo/simulate', { balls: 3 }, admin);
  await until(() => fan.balls.length === 5, 'the next timed ball');
  const gap = Date.parse(fan.balls[4]!.at) - Date.parse(fan.balls[3]!.at);
  assert.ok(gap >= 590, `the timed ball came ${gap} ms after the admin's last ball`);
});
