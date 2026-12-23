import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { scriptFor } from '../server/matchScript.ts';
import type { LeaderRow } from '../server/predictions.ts';
import type { Ball } from '../shared/cricket.ts';
import { bucketFor, pointsFor } from '../shared/predictions.ts';
import { adminToken, db, get, launch, post, signUp, troubledDb, until, watch, type Server } from './helpers.ts';

const PREDICT = '/api/matches/demo/predictions';

/** A server whose timer bowls the first ball and then waits a minute, so the test decides when balls come. */
async function quietServer(t: Parameters<typeof launch>[0]) {
  const server = await launch(t, 60_000);
  const admin = await adminToken(server);
  await waitForBalls(server, 1);
  return { server, admin };
}

async function waitForBalls(server: Server, count: number): Promise<Ball[]> {
  let balls: Ball[] = [];
  const deadline = Date.now() + 10_000;
  while (balls.length < count) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${count} balls`);
    balls = (await get(server, '/api/matches/demo/balls?since=0')).body.balls;
  }
  return balls;
}

/** Bowl balls until the given over of the first innings is finished. Returns every ball so far. */
async function bowlThrough(server: Server, admin: string, over: number): Promise<Ball[]> {
  while (true) {
    const balls: Ball[] = (await get(server, '/api/matches/demo/balls?since=0')).body.balls;
    if (balls.some((ball) => ball.innings === 1 && ball.over > over)) return balls;
    assert.equal((await post(server, '/api/matches/demo/simulate', { balls: 6 }, admin)).status, 200);
  }
}

test('a fan predicts the next over once, and a second try is refused', async (t) => {
  const { server } = await quietServer(t);
  const fan = await signUp(server);

  const first = await post(server, PREDICT, { innings: 1, over: 2, bucket: '6-10' }, fan.token);
  assert.equal(first.status, 201);
  assert.deepEqual(
    { ...first.body.prediction, id: undefined, createdAt: undefined },
    { id: undefined, createdAt: undefined, matchId: 'demo', loop: 0, innings: 1, over: 2, bucket: '6-10', status: 'pending', overRuns: null, points: null },
  );

  for (const bucket of ['6-10', '0-5']) {
    const again = await post(server, PREDICT, { innings: 1, over: 2, bucket }, fan.token);
    assert.equal(again.status, 409);
    assert.equal(again.body.prediction.id, first.body.prediction.id);
  }

  // Five at the same moment, for a new over: the database lets exactly one in.
  const burst = await Promise.all([1, 2, 3, 4, 5].map(() => post(server, PREDICT, { innings: 1, over: 3, bucket: '0-5' }, fan.token)));
  assert.deepEqual(burst.map((answer) => answer.status).sort(), [201, 409, 409, 409, 409]);
});

test('an over locks when its first ball is bowled', async (t) => {
  const { server, admin } = await quietServer(t);
  const fan = await signUp(server);

  // The first ball of the match has been bowled, so over 0 has started.
  const closed = await post(server, PREDICT, { innings: 1, over: 0, bucket: '0-5' }, fan.token);
  assert.equal(closed.status, 409);
  assert.deepEqual(closed.body.next, { loop: 0, innings: 1, over: 1 });

  assert.equal((await post(server, PREDICT, { innings: 1, over: 1, bucket: '0-5' }, fan.token)).status, 201);
  const balls = await bowlThrough(server, admin, 0);
  assert.ok(balls.some((ball) => ball.over === 1), 'over 1 has started');
  const late = await post(server, PREDICT, { innings: 1, over: 1, bucket: '0-5' }, await signUp(server).then((f) => f.token));
  assert.equal(late.status, 409);

  const { body } = await get(server, PREDICT, fan.token);
  assert.deepEqual(body.buckets, ['0-5', '6-10', '11+']);
  assert.equal(body.next.over, balls.at(-1)!.over + 1);
  assert.equal(body.predictions.length, 1);
});

test('predictions are scored once the over ends: 10, 3 or 0 points', async (t) => {
  const { server, admin } = await quietServer(t);
  const fans = await Promise.all(['Asha', 'Ravi', 'Meera'].map((name) => signUp(server, name)));
  const buckets = ['0-5', '6-10', '11+'] as const;
  for (const [index, fan] of fans.entries()) {
    assert.equal((await post(server, PREDICT, { innings: 1, over: 1, bucket: buckets[index] }, fan.token)).status, 201);
  }

  const balls = await bowlThrough(server, admin, 1);
  const runs = balls.filter((ball) => ball.innings === 1 && ball.over === 1).reduce((sum, ball) => sum + ball.runs, 0);

  for (const [index, fan] of fans.entries()) {
    // Scoring runs just after the ball goes out, so ask again until it is done.
    let prediction: { status: string; points: number; overRuns: number } | undefined;
    for (let tries = 0; prediction?.status !== 'scored' && tries < 200; tries += 1) {
      if (tries > 0) await sleep(20);
      prediction = (await get(server, PREDICT, fan.token)).body.predictions[0];
    }
    assert.equal(prediction!.overRuns, runs);
    assert.equal(prediction!.points, pointsFor(buckets[index]!, runs), `${buckets[index]} for ${runs} runs`);
  }

  const { body } = await get(server, '/api/matches/demo/leaderboard', fans[0]!.token);
  assert.equal(body.period, 'all');
  assert.equal(body.leaderboard.length, 3);
  const points = body.leaderboard.map((row: { points: number }) => row.points);
  assert.deepEqual(points, [...points].sort((a, b) => b - a), 'best first');
  assert.equal(body.me.userId, fans[0]!.user.id);
  assert.equal(body.me.points, pointsFor('0-5', runs));
  assert.equal(body.leaderboard[0].rank, 1);
});

test('a fan is on the leaderboard as soon as they predict, and ties share a rank', async (t) => {
  const { server } = await quietServer(t);
  // One after the other: a tie lists the earlier sign-up first.
  const asha = await signUp(server, 'Asha');
  const ravi = await signUp(server, 'Ravi');
  await post(server, PREDICT, { innings: 1, over: 5, bucket: '0-5' }, asha.token);
  await post(server, PREDICT, { innings: 1, over: 5, bucket: '11+' }, ravi.token);

  const { status, body } = await get(server, '/api/matches/demo/leaderboard');
  assert.equal(status, 200);
  assert.deepEqual(
    body.leaderboard.map(({ name, points, rank, predictions }: Record<string, unknown>) => ({ name, points, rank, predictions })),
    [
      { name: 'Asha', points: 0, rank: 1, predictions: 1 },
      { name: 'Ravi', points: 0, rank: 1, predictions: 1 },
    ],
  );
  assert.equal(body.me, null, 'no token, so no "me"');
  assert.equal((await get(server, '/api/matches/demo/leaderboard?limit=1')).body.leaderboard.length, 1);
  assert.equal((await get(server, '/api/matches/nope/leaderboard')).status, 404);
});

test('prediction requests are read forgivingly and refused clearly', async (t) => {
  const { server } = await quietServer(t);
  const fan = await signUp(server);

  assert.equal((await post(server, PREDICT, { innings: 1, over: 4, bucket: '0-5' })).status, 401);
  assert.equal((await post(server, '/api/matches/nope/predictions', { innings: 1, over: 4, bucket: '0-5' }, fan.token)).status, 404);
  for (const body of [
    {},
    { innings: 3, over: 4, bucket: '0-5' },
    { innings: 1, over: 20, bucket: '0-5' },
    { innings: 1, over: 2.5, bucket: '0-5' },
    { innings: 1, over: 'two', bucket: '0-5' },
    { innings: 1, over: 4, bucket: '5-10' },
    { innings: 1, over: 4, bucket: '0-5', loop: 'x' },
    { innings: 1, over: 4, bucket: '0-5', loop: 7 },
  ]) {
    const answer = await post(server, PREDICT, body, fan.token);
    assert.equal(answer.status, 400, JSON.stringify(body));
    assert.equal(typeof answer.body.error, 'string');
  }

  // Digits in strings, spaces and an en dash are all fine.
  assert.equal((await post(server, PREDICT, { innings: '1', over: '4', bucket: ' 6 - 10 ' }, fan.token)).status, 201);
  assert.equal((await post(server, PREDICT, { innings: 1, over: 5, bucket: '6\u201310' }, fan.token)).status, 201);
  // The next match can be predicted too.
  assert.equal((await post(server, PREDICT, { innings: 1, over: 0, bucket: '11+', loop: 1 }, fan.token)).status, 201);
});

test('pages that ask for extras get the leaderboard live; a plain connection still gets only balls', async (t) => {
  const { server, admin } = await quietServer(t);
  const fan = await signUp(server, 'Asha');
  const page = await watch(t, server, '&since=0&extras=1');
  const plain = await watch(t, server, '&since=0');
  await until(() => page.balls.some((message) => (message as { type: string }).type === 'leaderboard'), 'the leaderboard on joining');

  await post(server, PREDICT, { innings: 1, over: 1, bucket: '6-10' }, fan.token);
  await bowlThrough(server, admin, 1);
  const leaderboards = () =>
    page.balls.filter((message) => (message as { type: string }).type === 'leaderboard') as unknown as { top: { name: string }[] }[];
  await until(() => leaderboards().some((message) => message.top.some((row) => row.name === 'Asha')), 'a live leaderboard with Asha');

  await until(() => plain.balls.length >= 10, 'balls on the plain connection');
  assert.ok(plain.balls.every((message) => message.type === 'ball'), 'nothing but balls');
});

/**
 * On Postgres, a leaderboard query reads the data as it was when it started, and its answer can
 * arrive after another connection has saved a prediction or a score. Here the query runs at once
 * but its answer is held back while `slow` is on, which is that interleaving.
 */
function slowLeaderboardDb() {
  const state = { slow: false };
  const db = troubledDb(async (run, sql) => {
    const rows = await run();
    if (state.slow && sql.includes('RANK() OVER')) await sleep(500);
    return rows;
  });
  return { state, db };
}

test('a fan who predicts while the leaderboard is being loaded is on it straight after', async (t) => {
  const { state, db } = slowLeaderboardDb();
  const server = await launch(t, 60_000, db);
  await waitForBalls(server, 1);
  const asha = await signUp(server, 'Asha');
  const ravi = await signUp(server, 'Ravi');
  assert.equal((await post(server, PREDICT, { innings: 1, over: 5, bucket: '0-5' }, asha.token)).status, 201);

  state.slow = true;
  const loading = get(server, '/api/matches/demo/leaderboard'); // sees only Asha
  await sleep(50);
  assert.equal((await post(server, PREDICT, { innings: 1, over: 5, bucket: '11+' }, ravi.token)).status, 201);
  state.slow = false;
  await loading;

  const { body } = await get(server, '/api/matches/demo/leaderboard', ravi.token);
  assert.deepEqual(body.leaderboard.map((row: { name: string }) => row.name), ['Asha', 'Ravi']);
  assert.equal(body.me?.name, 'Ravi');
});

test('an over scored while the leaderboard is being loaded shows its points, live and on asking', async (t) => {
  const { state, db } = slowLeaderboardDb();
  const server = await launch(t, 60_000, db);
  await waitForBalls(server, 1);
  const admin = await adminToken(server);
  const fan = await signUp(server, 'Asha');
  const page = await watch(t, server, '&extras=1');
  const pushed = () => page.balls.filter((message) => (message as { type: string }).type === 'leaderboard') as unknown as { top: LeaderRow[] }[];
  await until(() => pushed().length === 1, 'the leaderboard sent on joining');

  // The first match plays script 0, so the right bucket for its over 1 is known: 10 points.
  const runs = scriptFor(0).deliveries.filter((d) => d.innings === 1 && d.over === 1).reduce((sum, d) => sum + d.runs, 0);
  assert.equal((await post(server, PREDICT, { innings: 1, over: 1, bucket: bucketFor(runs) }, fan.token)).status, 201);

  state.slow = true;
  const loading = get(server, '/api/matches/demo/leaderboard'); // sees the prediction still pending
  await sleep(50);
  await bowlThrough(server, admin, 1);
  await until(() => pushed().length === 2, 'the leaderboard sent after the over is scored');
  state.slow = false;
  await loading;

  assert.equal(pushed()[1]!.top[0]!.points, 10);
  assert.equal((await get(server, '/api/matches/demo/leaderboard', fan.token)).body.me.points, 10);
});

test("a fan's points count every prediction, though the list holds only the newest 50", async (t) => {
  const first = await launch(t, 60_000);
  const fan = await signUp(first);
  await first.stop();
  // 60 scored predictions of 10 points each, over two playings of the match.
  await db.query(
    `INSERT INTO predictions (match_id, match_loop, innings, over_no, user_id, bucket, status, over_runs, points)
     SELECT 'demo', n / 40, 1 + (n / 20) % 2, n % 20, $1, '0-5', 'scored', 3, 10 FROM generate_series(0, 59) AS n`,
    [fan.user.id],
  );
  const server = await launch(t, 60_000);
  const { body } = await get(server, PREDICT, fan.token);
  assert.equal(body.predictions.length, 50);
  assert.equal(body.points, 600);
  assert.equal((await get(server, '/api/matches/demo/leaderboard', fan.token)).body.me.points, 600, 'the same as the leaderboard');
});
