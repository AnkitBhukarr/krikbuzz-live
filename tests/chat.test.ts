import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breaksRules } from '../server/chatRules.ts';
import { FakeAi } from './fakeAi.ts';
import { db, get, launch, post, signUp, until, watch } from './helpers.ts';

const CHAT = '/api/matches/demo/chat';
const typeOf = (message: unknown) => (message as { type: string }).type;

test('a message is saved, answered with 201, and sent live to pages that asked for extras', async (t) => {
  const server = await launch(t, 60_000);
  const fan = await signUp(server, 'Asha');
  const page = await watch(t, server, '&extras=1');
  const plain = await watch(t, server, '');

  const { status, body } = await post(server, CHAT, { text: '  What a six!  ' }, fan.token);
  assert.equal(status, 201);
  assert.deepEqual({ ...body.message, id: undefined, createdAt: undefined }, {
    id: undefined, createdAt: undefined, matchId: 'demo', user: { id: fan.user.id, name: 'Asha' }, text: 'What a six!',
  });
  await until(() => page.balls.some((message) => typeOf(message) === 'chat'), 'the message on the page');
  assert.deepEqual((await get(server, CHAT)).body.messages, [body.message]);
  assert.deepEqual((await get(server, `${CHAT}?since=${body.message.id}`)).body.messages, []);
  assert.ok(plain.balls.every((message) => typeOf(message) === 'ball'), 'a plain connection gets only balls');

  // A page that joins later gets recent chat straight away.
  const later = await watch(t, server, '&extras=1');
  await until(() => later.balls.some((message) => typeOf(message) === 'chat'), 'recent chat on joining');
});

test('each fan can send 5 messages every 10 seconds; the 6th gets 429', async (t) => {
  const server = await launch(t, 60_000);
  const [asha, ravi] = [await signUp(server), await signUp(server)];
  for (let i = 1; i <= 5; i += 1) assert.equal((await post(server, CHAT, { text: `hello ${i}` }, asha.token)).status, 201);

  const sixth = await post(server, CHAT, { text: 'hello 6' }, asha.token);
  assert.equal(sixth.status, 429);
  assert.ok(Number(sixth.headers.get('retry-after')) >= 1);
  assert.ok(sixth.body.retryAfter >= 1);
  assert.equal((await post(server, CHAT, { text: 'hello' }, ravi.token)).status, 201, 'other fans are not affected');
});

test('obvious abuse is blocked with 422 by our own rules, without asking the AI', async (t) => {
  const ai = new FakeAi();
  const server = await launch(t, 60_000, db, ai);
  const fans = await Promise.all([1, 2, 3].map(() => signUp(server)));
  const cases: [string, string][] = [
    ['you are an idiot', 'harassment'],
    ['f u c k... FUUUCK you', 'harassment'],
    ['teri maa ki, madarchod', 'harassment'],
    ['call me on 98765 43210', 'personal_info'],
    ['free tickets at www.example.com', 'spam'],
    ['I will kill you', 'violence'],
  ];
  for (const [index, [text, category]] of cases.entries()) {
    const fan = fans[index % fans.length]!; // spread over fans, so the rate limit stays out of it
    const answer = await post(server, CHAT, { text }, fan.token);
    assert.equal(answer.status, 422, text);
    assert.equal(answer.body.category, category, text);
  }
  assert.equal(ai.count('moderate'), 0);
  assert.deepEqual((await get(server, CHAT)).body.messages, []);
});

test('our rules leave cricket talk alone', () => {
  for (const text of [
    'What a stupid shot that was',
    'you know, that was a stupid shot',
    'Kohli is going to murder this bowling',
    'Need 45 from 20, still possible',
    'Over.In the next one he got a four',
    'Bumrah 4-0-21-3, brilliant',
  ]) {
    assert.equal(breaksRules(text), null, text);
  }
});

test('the AI blocks what our rules miss, and each text is only checked once', async (t) => {
  const ai = new FakeAi();
  ai.moderation = (text) => (text.includes('worthless') ? { allowed: false, category: 'harassment' } : { allowed: true, category: 'none' });
  const server = await launch(t, 60_000, db, ai);
  const fan = await signUp(server);

  const bad = await post(server, CHAT, { text: 'you are worthless' }, fan.token);
  assert.deepEqual([bad.status, bad.body.category], [422, 'harassment']);
  assert.equal((await post(server, CHAT, { text: 'Great over' }, fan.token)).status, 201);
  assert.equal((await post(server, CHAT, { text: 'great   OVER' }, fan.token)).status, 201);
  assert.equal(ai.count('moderate'), 2, 'the same words in other capitals were not checked again');
  const [row] = await db.query<{ moderation: string }>('SELECT moderation FROM chat_messages ORDER BY id LIMIT 1');
  assert.equal(row!.moderation, 'ai');
});

test('when the AI is slow the message is shown, and taken down if the AI then says no', async (t) => {
  const ai = new FakeAi();
  ai.delayMs = 2_500;
  ai.moderation = () => ({ allowed: false, category: 'harassment' });
  const server = await launch(t, 60_000, db, ai);
  const fan = await signUp(server);
  const page = await watch(t, server, '&extras=1');

  const started = Date.now();
  const answer = await post(server, CHAT, { text: 'something subtle' }, fan.token);
  assert.equal(answer.status, 201);
  assert.ok(Date.now() - started < 2_400, 'the sender did not wait for the AI');
  await until(() => page.balls.some((message) => typeOf(message) === 'chat-removed'), 'the message to be taken down');
  assert.deepEqual((await get(server, CHAT)).body.messages, []);
  const [row] = await db.query<{ removed: boolean }>('SELECT removed_at IS NOT NULL AS removed FROM chat_messages');
  assert.equal(row!.removed, true);
});

test('when the AI fails, messages that pass our rules still go through', async (t) => {
  const ai = new FakeAi();
  ai.failing = true;
  const server = await launch(t, 60_000, db, ai);
  const fan = await signUp(server);
  assert.equal((await post(server, CHAT, { text: 'Come on Kochi!' }, fan.token)).status, 201);
  const [row] = await db.query<{ moderation: string }>('SELECT moderation FROM chat_messages');
  assert.equal(row!.moderation, 'rules');
});

test('chat requests are checked: sign-in, match, and text length', async (t) => {
  const server = await launch(t, 60_000);
  const fan = await signUp(server);
  assert.equal((await post(server, CHAT, { text: 'hi' })).status, 401);
  assert.equal((await post(server, '/api/matches/nope/chat', { text: 'hi' }, fan.token)).status, 404);
  for (const body of [{}, { text: '   ' }, { text: 'x'.repeat(281) }, { text: { nested: true } }]) {
    assert.equal((await post(server, CHAT, body, fan.token)).status, 400, JSON.stringify(body).slice(0, 40));
  }
  assert.equal((await post(server, CHAT, { message: 'message works too' }, fan.token)).status, 201);
  assert.equal((await post(server, CHAT, { text: '🏏'.repeat(280) }, fan.token)).status, 201, '280 emoji are 280 characters');
  assert.equal((await get(server, '/api/matches/nope/chat')).status, 404);
  assert.equal((await get(server, `${CHAT}?since=abc`)).status, 400);
});
