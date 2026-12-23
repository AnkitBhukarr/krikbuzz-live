import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiGuard } from '../server/ai/guard.ts';
import { Chat } from '../server/chat.ts';
import { breaksRules } from '../server/chatRules.ts';
import { LiveMatch } from '../server/liveMatch.ts';
import type { TokenUser } from '../server/tokens.ts';
import { UserStore } from '../server/users.ts';
import { FakeAi } from './fakeAi.ts';
import { db, get, launch, post, signUp, troubledDb, until, watch } from './helpers.ts';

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
    // Hinglish and names that start like swear words
    'Fukat mein wicket de diya',
    'Ye toh fukra nikla',
    'Fukrey wali batting',
    'Steve Harmison bowled well',
    'Benched again, sad',
    'Bhosale bats well',
    'chutney sandwich in the stands',
    // "cnt" is "can't"
    'I cnt wait for the final',
    'cnt believe that catch',
    // No space after a full stop, which our masks must not read as hidden letters
    'Struggling a bit.Chahal should bowl now',
    'Guess who.Returns to bowl',
    'Won it.Net run rate up',
    'Well-played, follow-on avoided, hat-trick ball next',
    'Mr.Kohli and A.B. de Villiers',
    "who're you supporting? we're with Kochi, it's close",
    'Kohli,Chahal and Bumrah',
    'So...Fun match',
    // A digit before the letters, and words that start like Hinglish abuse
    'Two 6s,hit wicket next ball',
    "India's bench-depth is unreal",
    'Bench-Dhoni debate',
    'Collapse at the fag end of the innings',
    'choti si baat',
    // Threats in words, but cricket talk
    'Bumrah will kill them with yorkers',
    'One bad over can kill your run rate',
    'Rain will kill your chances of a result',
    // Accents and other scripts
    'Müller and Pérez, señor Dhoni',
    'КАКОЙ УДАР',
    'ΚΑΛΗ ΜΠΑΛΙΑ',
    // At-signs and the endings of words that are not links or emails
    'Kohli@100.Legend',
    'over.in the next one',
    'R&D, Q&A, Wow!Great shot',
  ]) {
    assert.equal(breaksRules(text), null, text);
  }
});

test('the AI blocks what our rules miss, and a text it has judged is not sent to it again', async (t) => {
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

test('the AI judges each text, even texts that differ only in emoji', async (t) => {
  const ai = new FakeAi();
  ai.moderation = (text) => (text.includes('🖕') ? { allowed: false, category: 'harassment' } : { allowed: true, category: 'none' });
  const server = await launch(t, 60_000, db, ai);
  const [asha, ravi] = [await signUp(server), await signUp(server)];

  assert.equal((await post(server, CHAT, { text: '🔥🔥🔥' }, asha.token)).status, 201);
  assert.equal((await post(server, CHAT, { text: '🖕🖕🖕' }, ravi.token)).status, 422, 'one fine emoji message lets no other through');
  assert.equal((await post(server, CHAT, { text: 'Kohli 🖕' }, ravi.token)).status, 422);
  assert.equal((await post(server, CHAT, { text: 'Kohli 🐐' }, asha.token)).status, 201, 'one blocked message blocks no other');
  assert.equal(ai.count('moderate'), 4);
});

test('numbers that are not phone numbers are fine: times, scores, years', async (t) => {
  const server = await launch(t, 60_000);
  const fan = await signUp(server);
  assert.equal((await post(server, CHAT, { text: `Test message at ${Date.now()}` }, fan.token)).status, 201);
  for (const text of [
    `msg ${Math.random()}`,
    'msg 0.9876543210',
    'Finals in 2003 2011 2023',
    'Last two overs: 1 4 0 6 2 1 4 4 0 1 2 6',
    'Top scores 98 76 54 32 10',
    'Totals 150 160 170 180',
    'RRR@10.5 now',
    'Need 120@8.5',
    // decimals, whose digits after the point are not a number
    'SR 166.6666666667',
    'Win prob 12.9876543210',
    // digits of other scripts that are not a phone number
    '९८ रन चाहिए',
  ]) {
    assert.equal(breaksRules(text), null, text);
  }
  for (const text of [
    'call 9876543210',
    'ring +91-98765-43210',
    'my number is 09876543210',
    'call me 987 654 3210',
    'call me 9876-543210',
    'call me 98-76-54-32-10',
    'call me +44 7911 123456',
    'call +1 415 555 2671',
    // with other numbers next to it
    'call me 9876543210 000',
    'whatsapp 9876543210 100% genuine',
    '98765 43210 100',
    '9876543210-12',
    '0091 98765 43210',
    '+91 09876543210',
    'Mob.9876543210',
    // full-width digits, and digits of other scripts
    'call ９８７６５４３２１０',
    'call ९८७६५४३२१०',
    'call ৯৮৭৬৫৪৩২১০',
    'call ۹۸۷۶۵۴۳۲۱۰',
    'call me 9876543210.50',
    'call me 98765.43210',
    'mail me at abc@gmail.com',
    'ABC@GMAIL.COM',
  ]) {
    assert.equal(breaksRules(text), 'personal_info', text);
  }
});

test('our rules see through stars, other masks and hidden characters', async (t) => {
  for (const text of [
    'f*ck you',
    'f**k off',
    'fuk you',
    'f*** you',
    'fu\u200Bck you',
    'sh*t team',
    'fu\u034Fck you',
    'f\uFE0Fuck you',
    'f\u00AD*** you',
    'b*tch',
    'a**hole',
    'c*nt',
    'ch*tiya',
    'g*ndu',
    'f#ck you',
    'f@ck you',
    'f.ck you',
    'f-ck you',
    'f_ck you',
    'f-u-c-k you',
    'f%ck you',
    "f'ck you",
    'f+ck you',
    'c.nt',
    'b-tch',
    'a--hole',
    'fu\uFFF9ck you',
    'motherfucker',
    'behenchod',
    'chutiye',
    'maderchod',
    'bhosadike',
    'fu\u0441k you', // a Cyrillic "с"
    '\uFF46\uFF55\uFF43\uFF4B you', // full-width letters
    'f..ck you',
    'f\u2026ck you', // an ellipsis
    'f!ck you',
    'f$ck you',
    'f&ck you',
    'f|ck you',
    'f\u00B7ck you',
    'f\u2018ck you',
    'c%nt',
    "c'nt",
    'f### off',
    'F--- you umpire',
    'f\u00FCck you', // an accent
    'f\u0336u\u0336c\u0336k\u0336 you', // struck through
    'S\u041D\u0406\u0422 team', // Cyrillic capitals
    '\u0392ITCH', // a Greek capital
    'chootiya',
  ]) {
    assert.equal(breaksRules(text), 'harassment', text);
  }
  for (const text of ['I will kill you', 'i will kill your family', 'kill ur mom']) assert.equal(breaksRules(text), 'violence', text);
  for (const text of ['t.me/cricketbets', 'youtu.be/abc', 'fairplay.club', 'lotus365.vip']) assert.equal(breaksRules(text), 'spam', text);
  assert.equal(breaksRules("I can't wait"), null);
  assert.equal(breaksRules('call me 98765\u200D43210'), 'personal_info');
  const server = await launch(t, 60_000);
  const fan = await signUp(server);
  for (const text of ['\u200B\u200B\u200B', '\u3164\u3164', '\u2800\u2800', '\u00AD\u034F', '\uFFF9\uFFF9']) {
    assert.equal((await post(server, CHAT, { text }, fan.token)).status, 400, `${JSON.stringify(text)} shows nothing, so it is an empty message`);
  }
  const { body } = await post(server, CHAT, { text: 'Go\u202E Kochi\u200B!' }, fan.token);
  assert.equal(body.message.text, 'Go Kochi!', 'characters that hide or turn text around are removed');
});

test('a message still waiting for the AI when the server stopped is not shown after a restart', async (t) => {
  const first = await launch(t, 60_000);
  const fan = await signUp(first);
  await first.stop();
  await db.query(
    `INSERT INTO chat_messages (match_id, user_id, text, moderation) VALUES ('demo', $1, 'never judged', 'pending'), ('demo', $1, 'judged fine', 'ai')`,
    [fan.user.id],
  );
  const server = await launch(t, 60_000);
  assert.deepEqual((await get(server, CHAT)).body.messages.map((message: { text: string }) => message.text), ['judged fine']);
});

test('a message the AI takes down leaves every page, even when the database fails to record it', async (t) => {
  const ai = new FakeAi();
  ai.delayMs = 2_000;
  ai.moderation = () => ({ allowed: false, category: 'harassment' });
  let failed = false;
  const flaky = troubledDb(async (run, sql) => {
    if (!failed && sql.includes('SET removed_at')) {
      failed = true;
      throw new Error('Query read timeout');
    }
    return run();
  });
  const server = await launch(t, 60_000, flaky, ai);
  const fan = await signUp(server);
  const page = await watch(t, server, '&extras=1');

  const { body } = await post(server, CHAT, { text: 'something subtle' }, fan.token);
  const removed = (message: unknown) => typeOf(message) === 'chat-removed' && (message as { id: number }).id === body.message.id;
  await until(() => page.balls.some(removed), 'the message to be taken down');
  assert.equal(failed, true, 'the database did fail');
  assert.deepEqual((await get(server, CHAT)).body.messages, []);

  // A page that was away at that moment may still show it: on joining, it is told too.
  const later = await watch(t, server, '&extras=1');
  await until(() => later.balls.some(removed), 'the take-down sent on joining');
});

test("each fan, and each network, has a daily share of AI checks, so no one fan or network can use up everyone's", async (t) => {
  await launch(t, 60_000); // makes the demo match
  const ai = new FakeAi();
  const chat = new Chat(db, new AiGuard(ai), () => {}, { perFan: 3, perNetwork: 4 });
  const users = new UserStore(db);
  const fan = async (name: string): Promise<TokenUser> => ({ id: (await users.create(`${name}@example.com`, name, 'hash'))!.id, name, role: 'fan' });
  const [asha, ravi] = [await fan('asha'), await fan('ravi')];
  const match = new LiveMatch('demo', 'Demo', []);
  const send = async (user: TokenUser, text: string, network = '10.0.0.1') => (await chat.post(match, user, { text }, network)).status;

  for (const text of ['Come on', 'Great over', 'What a catch']) assert.equal(await send(asha, text), 201);
  assert.equal(await send(asha, 'Brilliant'), 429, "past Asha's own share");
  assert.equal(await send(asha, 'great over'), 201, 'a text the AI has already judged uses no share');
  assert.equal(await send(ravi, 'Well bowled'), 201);
  assert.equal(ai.count('moderate'), 4, "the network's share is used up");

  // Others on that network are not refused for what was sent before: our word rules check them.
  assert.equal(await send(ravi, 'Nice shot'), 201);
  assert.equal(await send(ravi, 'f*ck this'), 422);
  assert.equal(ai.count('moderate'), 4);
  const [row] = await db.query<{ moderation: string }>(`SELECT moderation FROM chat_messages WHERE text = 'Nice shot'`);
  assert.equal(row?.moderation, 'rules');
  assert.equal(await send(ravi, 'Lovely drive', '10.0.0.2'), 201, 'from another network, the AI checks again');
  assert.equal(ai.count('moderate'), 5);
});

test('a page that joins after a restart is told which messages were taken down or never judged', async (t) => {
  const first = await launch(t, 60_000);
  const fan = await signUp(first);
  await first.stop();
  const [gone, waiting, judging, fine] = await db.query<{ id: number }>(
    `INSERT INTO chat_messages (match_id, user_id, text, moderation, removed_at, created_at)
     VALUES ('demo', $1, 'taken down', 'ai', now(), now()), ('demo', $1, 'never judged', 'pending', NULL, now() - interval '1 minute'),
            ('demo', $1, 'still being judged', 'pending', NULL, now()), ('demo', $1, 'judged fine', 'ai', NULL, now())
     RETURNING id`,
    [fan.user.id],
  );
  // Pages reconnect keeping the chat they had, so they must be told to drop these.
  const server = await launch(t, 60_000);
  const page = await watch(t, server, '&extras=1');
  const removed = () => page.balls.filter((message) => typeOf(message) === 'chat-removed').map((message) => (message as unknown as { id: number }).id);
  await until(() => removed().includes(gone!.id) && removed().includes(waiting!.id), 'the take-downs sent on joining');
  assert.equal(removed().includes(fine!.id), false);
  // In a deploy, the old server may still be about to approve this one.
  assert.equal(removed().includes(judging!.id), false);
});

test('a message another server takes down comes down on this one too', async (t) => {
  await launch(t, 60_000); // makes the demo match
  const user = (await new UserStore(db).create(`sync.${Date.now()}@example.com`, 'Sync', 'hash'))!;
  const published: { type?: string; id?: number }[] = [];
  const chat = new Chat(db, new AiGuard(new FakeAi()), (_matchId, message) => published.push(message), { syncMs: 50 });
  await chat.load(['demo']);
  t.after(() => chat.stop());
  const [shown, judging] = await db.query<{ id: number }>(
    `INSERT INTO chat_messages (match_id, user_id, text, moderation) VALUES ('demo', $1, 'shown', 'ai'), ('demo', $1, 'being judged', 'pending') RETURNING id`,
    [user.id],
  );
  const takenDown = (id: number) => published.filter((message) => message.type === 'chat-removed' && message.id === id).length;

  // The other server (in a deploy, the old one) takes a message down.
  await db.query('UPDATE chat_messages SET removed_at = now() WHERE id = $1', [shown!.id]);
  await until(() => takenDown(shown!.id) === 1, 'the take-down');
  // A message the other server is still judging is left to it, until long past the AI's limit.
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(takenDown(judging!.id), 0);
  await db.query(`UPDATE chat_messages SET created_at = now() - interval '1 minute' WHERE id = $1`, [judging!.id]);
  await until(() => takenDown(judging!.id) === 1, 'the never-judged message to be taken down');
  assert.equal(takenDown(shown!.id), 1, 'each take-down is sent once');
});

test('a message another server was judging at start-up is shown here once that server approves it', async (t) => {
  await launch(t, 60_000); // makes the demo match
  const user = (await new UserStore(db).create(`waiting.${Date.now()}@example.com`, 'Waiting', 'hash'))!;
  // The old server showed it and is still waiting for the AI when this one starts.
  const [waiting] = await db.query<{ id: number }>(
    `INSERT INTO chat_messages (match_id, user_id, text, moderation) VALUES ('demo', $1, 'fine but slow', 'pending') RETURNING id`,
    [user.id],
  );
  const published: { type?: string; id?: number }[] = [];
  const chat = new Chat(db, new AiGuard(new FakeAi()), (_matchId, message) => published.push(message), { syncMs: 50 });
  await chat.load(['demo']);
  t.after(() => chat.stop());
  assert.ok(!chat.recent('demo').some((message) => message.id === waiting!.id), 'not shown before it is judged');

  // The old server's AI approves it: fans who joined this server get it too, once.
  await db.query(`UPDATE chat_messages SET moderation = 'ai' WHERE id = $1`, [waiting!.id]);
  await until(() => published.some((message) => message.type === 'chat' && message.id === waiting!.id), 'the approved message');
  assert.ok(chat.recent('demo').some((message) => message.id === waiting!.id));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(published.filter((message) => message.id === waiting!.id).length, 1, 'announced once, and never taken down');
});

test('a message the AI approves late stays up even if saving the approval fails', async (t) => {
  await launch(t, 60_000); // makes the demo match
  const ai = new FakeAi();
  ai.delayMs = 2_000; // past the sender's wait, so the message is shown before the answer
  let failures = 0;
  const flaky = troubledDb(async (run, sql) => {
    if (sql.includes('SET moderation')) {
      failures += 1;
      throw new Error('Query read timeout');
    }
    return run();
  });
  const published: { type?: string; id?: number }[] = [];
  const chat = new Chat(flaky, new AiGuard(ai), (_matchId, message) => published.push(message), { syncMs: 50 });
  await chat.load(['demo']);
  t.after(() => chat.stop());
  const user = (await new UserStore(db).create(`unsaved.${Date.now()}@example.com`, 'Unsaved', 'hash'))!;
  const sent = await chat.post(new LiveMatch('demo', 'Demo', []), { id: user.id, name: 'Unsaved', role: 'fan' }, { text: 'a perfectly fine message' });
  const id = (sent.body as { message: { id: number } }).message.id;

  await until(() => failures === 2, 'both tries to save the approval to fail');
  // Long past the AI's limit it still says 'pending', which would read as never judged.
  await db.query(`UPDATE chat_messages SET created_at = now() - interval '1 minute' WHERE id = $1`, [id]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(published.filter((message) => message.type === 'chat-removed' && message.id === id).length, 0);
  assert.ok(chat.recent('demo').some((message) => message.id === id));
});
