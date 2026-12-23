import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inningsFinished, matchResult, type Ball } from '../shared/cricket.ts';
import { bucketFor, nextOver, overState, pointsFor } from '../shared/predictions.ts';
import { SCRIPT_COUNT, scriptFor } from '../server/matchScript.ts';

/** A whole scripted match as balls, the way the simulator bowls them. */
function playScript(loop: number): Ball[] {
  return scriptFor(loop).deliveries.map((delivery, index) => ({
    ...delivery,
    type: 'ball' as const,
    matchId: 'demo',
    seq: index + 1,
    loop,
    at: new Date(0).toISOString(),
  }));
}

test('runs fall into buckets 0-5, 6-10 and 11+', () => {
  assert.deepEqual([0, 5, 6, 10, 11, 30].map(bucketFor), ['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
});

test('10 points for the right bucket, 3 for the one next to it, either way, and 0 for the far end', () => {
  assert.equal(pointsFor('6-10', 8), 10);
  assert.equal(pointsFor('0-5', 8), 3);
  assert.equal(pointsFor('11+', 8), 3);
  assert.equal(pointsFor('6-10', 3), 3);
  assert.equal(pointsFor('11+', 3), 0);
  assert.equal(pointsFor('0-5', 14), 0);
});

test('inningsFinished agrees with the scripts about where every innings ends', () => {
  for (let loop = 0; loop < SCRIPT_COUNT; loop += 1) {
    const balls = playScript(loop);
    balls.forEach((ball, index) => {
      const next = balls[index + 1];
      const endsHere = next === undefined || next.innings !== ball.innings;
      assert.equal(inningsFinished(ball), endsHere, `script ${loop}, ball ${index}`);
    });
  }
});

test('the next over is one nobody has bowled, and it is the next to start unless the innings ends first', () => {
  for (let loop = 0; loop < SCRIPT_COUNT; loop += 1) {
    const balls = playScript(loop);
    const history = [...balls, ...playScript(loop + 1)]; // this match, then the next one
    balls.forEach((ball, index) => {
      const next = nextOver(ball);
      const where = `script ${loop} ball ${index}: over ${next.loop}/${next.innings}/${next.over}`;
      const sameOver = (b: Ball) => b.loop === next.loop && b.innings === next.innings && b.over === next.over;
      assert.ok(!history.slice(0, index + 1).some(sameOver), `${where} has already started`);

      // Nobody can know an innings will end early, so the over may never come. Then it is void.
      const firstToStart = history.slice(index + 1).find((b) => b.loop !== ball.loop || b.innings !== ball.innings || b.over !== ball.over);
      const isNext = firstToStart !== undefined && sameOver(firstToStart);
      assert.ok(isNext || overState(history, next).kind === 'void', `${where} is neither next nor void`);
    });
    assert.notEqual(matchResult(balls.at(-1)!), null);
  }
});

test('an over is scored once it ends, with every run including extras', () => {
  const balls = playScript(0);
  const overSix = balls.filter((ball) => ball.innings === 1 && ball.over === 6);
  const lastOfOver = balls.indexOf(overSix.at(-1)!);
  const ref = { loop: 0, innings: 1 as const, over: 6 };

  assert.deepEqual(overState(balls.slice(0, lastOfOver), ref), { kind: 'open' });
  assert.deepEqual(overState(balls.slice(0, lastOfOver + 1), ref), {
    kind: 'complete',
    runs: overSix.reduce((sum, ball) => sum + ball.runs, 0),
  });
});

test('an over that will never be bowled is void', () => {
  // Find a script whose chase is won, or whose first innings is all out, before 20 overs.
  for (let loop = 0; loop < SCRIPT_COUNT; loop += 1) {
    const balls = playScript(loop);
    const unbowled = [1, 2]
      .flatMap((innings) => Array.from({ length: 20 }, (_, over) => ({ loop, innings: innings as 1 | 2, over })))
      .find((ref) => !balls.some((ball) => ball.innings === ref.innings && ball.over === ref.over));
    if (!unbowled) continue;

    assert.deepEqual(overState(balls.slice(0, 10), unbowled), { kind: 'open' }, 'not known yet early on');
    const withNextMatch = [...balls, { ...playScript(loop + 1)[0]!, seq: balls.at(-1)!.seq + 1 }];
    assert.deepEqual(overState(withNextMatch, unbowled), { kind: 'void' });
    assert.deepEqual(overState(withNextMatch, { loop: loop - 1, innings: 1, over: 0 }), { kind: 'void' }, 'too old to know');
    return;
  }
  assert.fail('no script ends an innings early');
});
