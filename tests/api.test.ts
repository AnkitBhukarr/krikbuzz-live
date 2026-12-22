import assert from 'node:assert/strict';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { scriptFor } from '../server/matchScript.ts';
import { assertNoGaps, get, launch, until, watch } from './helpers.ts';

test('the API answers as the brief asks', async (t) => {
  const server = await launch(t, 20);
  assert.deepEqual(await get(server, '/api/health'), { status: 200, body: { status: 'ok' } });
  const { body } = await get(server, '/api/matches');
  assert.equal(body.matches[0].id, 'demo');
});

test('unknown matches and bad values are refused clearly', async (t) => {
  const server = await launch(t, 20);
  assert.equal((await get(server, '/api/matches/nope')).status, 404);
  assert.equal((await get(server, '/api/matches/nope/balls')).status, 404);
  assert.equal((await get(server, '/api/matches/demo/balls?since=abc')).status, 400);
  assert.equal((await get(server, '/api/matches/demo/balls?since=1.5')).status, 400);
  assert.equal((await get(server, '/api/nope')).status, 404);

  const answerTo = (path: string) =>
    new Promise((resolve) => {
      new WebSocket(`ws://localhost:${server.port}${path}`)
        .on('unexpected-response', (_request, response) => resolve(response.statusCode))
        .on('open', () => resolve('accepted'))
        .on('error', resolve);
    });
  assert.equal(await answerTo('/ws?matchId=nope'), 404);
  assert.equal(await answerTo('/ws?matchId=demo&since=abc'), 400);
  assert.equal(await answerTo('/elsewhere?matchId=demo'), 404);
});

test('GET balls returns every ball after `since`, in order', async (t) => {
  const server = await launch(t, 20);
  const fan = await watch(t, server);
  await until(() => fan.balls.length >= 5, 'five balls');

  const { body } = await get(server, '/api/matches/demo/balls?since=2');
  assertNoGaps(body.balls, 3);
  assert.ok(body.balls.length >= 3);
  const farAhead = await get(server, '/api/matches/demo/balls?since=99999999999');
  assert.deepEqual(farAhead, { status: 200, body: { balls: [] } });
});

test('GET match returns the match being played now, and who won the last one', async (t) => {
  const server = await launch(t, 1);
  const fan = await watch(t, server, '&since=0');
  await until(() => fan.balls.some((ball) => ball.loop === 1), 'the second match');

  const { match } = (await get(server, '/api/matches/demo')).body;
  assertNoGaps(match.balls, scriptFor(0).deliveries.length + 1);
  assert.equal(match.balls[0].loop, 1);
  assert.equal(match.previousResult, 'Kochi Kingfishers won by 4 wickets');
});

test('a request that offers HTTP/2 still gets a normal answer', async (t) => {
  const server = await launch(t, 20);
  const offer = { Connection: 'Upgrade, HTTP2-Settings', Upgrade: 'h2c', 'HTTP2-Settings': 'AAMAAABkAARAAAAAAAIAAAAA' };
  const response = await new Promise<IncomingMessage>((resolve) =>
    httpGet(`http://localhost:${server.port}/api/health`, { headers: offer }, resolve),
  );
  assert.equal(response.statusCode, 200);
  response.resume();
});

test('the health check fails once no ball has been bowled for 15 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const server = await launch(t, 60_000);
  assert.equal((await get(server, '/api/health')).status, 200);
  t.mock.timers.tick(16_000);
  assert.equal((await get(server, '/api/health')).status, 503);
});
