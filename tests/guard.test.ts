import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiGuard } from '../server/ai/guard.ts';
import { FakeAi } from './fakeAi.ts';

const cast = { teams: [], players: [] };

test('with no AI, every call returns null at once', async () => {
  const guard = new AiGuard(null);
  assert.equal(guard.enabled, false);
  assert.equal(await guard.run('ask', (ai, signal) => ai.readQuestion('q', cast, signal)), null);
});

test('after 3 failures in a row the AI is left alone for a minute', async () => {
  const ai = new FakeAi();
  ai.failing = true;
  const guard = new AiGuard(ai);
  for (let i = 0; i < 3; i += 1) assert.equal(await guard.run('ask', (ai, signal) => ai.readQuestion('q', cast, signal)), null);
  assert.equal(guard.available('ask'), false);
  assert.equal(await guard.run('commentary', (ai, signal) => ai.commentate({}, signal)), null);
  assert.equal(ai.calls.length, 3, 'no call was made while paused');
  assert.equal(guard.available('ask', Date.now() + 61_000), true, 'a minute later it is tried again');
});

test('each purpose has a daily limit, which starts again the next day (UTC)', async () => {
  const ai = new FakeAi();
  const guard = new AiGuard(ai, { summary: 2 });
  const summarize = () => guard.run('summary', (ai, signal) => ai.summarizeInnings({}, signal));
  assert.notEqual(await summarize(), null);
  assert.notEqual(await summarize(), null);
  assert.equal(await summarize(), null);
  assert.equal(ai.count('summarizeInnings'), 2);
  assert.equal(guard.available('moderation'), true, 'other purposes have their own limit');
  assert.equal(guard.available('summary', Date.now() + 24 * 60 * 60_000), true);
});
