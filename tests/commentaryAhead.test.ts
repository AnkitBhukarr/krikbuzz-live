import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiGuard } from '../server/ai/guard.ts';
import { Commentary, factsOf, type Line } from '../server/commentary.ts';
import { scriptFor } from '../server/matchScript.ts';
import type { Ball } from '../shared/cricket.ts';
import { FakeAi } from './fakeAi.ts';
import { db, until } from './helpers.ts';

const SCRIPT = scriptFor(0).deliveries.slice(0, 45);
const savedLines = () => db.query<{ value: { text?: string; refused?: string } }>(`SELECT value FROM ai_texts WHERE key LIKE 'commentary:%'`);
const asBall = (index: number): Ball => ({ type: 'ball', matchId: 'demo', seq: index + 1, loop: 0, at: '', ...SCRIPT[index]! });

test('lines are written before their balls are bowled, 20 to a request, and a restart carries on', async () => {
  const ai = new FakeAi();
  const published: Line[] = [];
  const commentary = new Commentary(db, new AiGuard(ai), (_matchId, message) => published.push(...(message as { lines: Line[] }).lines));
  commentary.writeAhead(SCRIPT, 1);
  await until(async () => (await savedLines()).length === 45, 'all the lines');
  assert.deepEqual(ai.calls.map((call) => (call.input as object[]).length), [20, 20, 5]);

  commentary.add(asBall(30));
  await until(() => published.length === 1, 'the line of a bowled ball');
  assert.equal(published[0]!.source, 'ai');
  assert.equal(ai.count('commentate'), 0, 'its line was ready, so the AI was not asked');
  await commentary.stop();

  const again = new Commentary(db, new AiGuard(ai), () => {});
  again.writeAhead(SCRIPT, 1);
  await again.stop();
  assert.equal(ai.calls.length, 3, 'nothing is written twice');
});

test('a refused line gets two more tries, and then its ball keeps the plain line', async () => {
  const ai = new FakeAi();
  const [never, second] = [factsOf(SCRIPT[0]!).ball, factsOf(SCRIPT[1]!).ball];
  const tries: Record<string, number> = {};
  ai.commentary = (facts) => {
    const ball = String(facts.ball);
    tries[ball] = (tries[ball] ?? 0) + 1;
    const wrong = ball === never || (ball === second && tries[ball] < 2);
    return wrong ? 'Shades of Dhoni there, what a shot' : `${facts.bowler} to ${facts.striker}: ${facts.what}.`;
  };
  const commentary = new Commentary(db, new AiGuard(ai), () => {});
  commentary.writeAhead(SCRIPT.slice(0, 3), 1);
  await until(async () => (await savedLines()).length === 3, 'every ball to be settled');
  await commentary.stop();
  assert.equal(tries[never], 3);
  assert.equal(tries[second], 2);
  assert.equal((await savedLines()).filter((row) => row.value.refused).length, 1);
});

test('when the AI fails, nothing is saved, and stopping does not wait for a slow AI', async () => {
  const failing = new FakeAi();
  failing.failing = true;
  const first = new Commentary(db, new AiGuard(failing), () => {});
  first.writeAhead(SCRIPT.slice(0, 3), 1);
  await until(() => failing.calls.length === 3, 'three tries');
  await first.stop();
  assert.equal((await savedLines()).length, 0);

  const slow = new FakeAi();
  slow.delayMs = 30_000;
  const second = new Commentary(db, new AiGuard(slow), () => {});
  second.writeAhead(SCRIPT.slice(0, 3), 1);
  await until(() => slow.calls.length === 1, 'the slow request');
  const started = Date.now();
  await second.stop();
  assert.ok(Date.now() - started < 1_000, 'the request was given up at once');
});
