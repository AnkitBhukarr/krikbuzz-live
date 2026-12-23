import assert from 'node:assert/strict';
import { test } from 'node:test';
import { numbersIn, problemWith } from '../server/ai/checks.ts';
import { AiGuard } from '../server/ai/guard.ts';
import { Commentary, factsOf, plainLine, type Line } from '../server/commentary.ts';
import { LiveMatch } from '../server/liveMatch.ts';
import { SCRIPT_COUNT, scriptFor } from '../server/matchScript.ts';
import { checkedSummary, inningsFacts, plainSummary } from '../server/summaries.ts';
import type { Ball } from '../shared/cricket.ts';
import { FakeAi } from './fakeAi.ts';
import { adminToken, db, get, launch, post, until, watch, type Server } from './helpers.ts';

type Message = { type: string; lines?: { seq: number; text: string; source: string }[]; [key: string]: unknown };
const SCRIPT = scriptFor(0).deliveries;
const FOUR = SCRIPT.find((delivery) => delivery.batRuns === 4 && delivery.extraType === null)!;

async function bowl(server: Server, balls: number): Promise<Ball[]> {
  const answer = await post(server, '/api/matches/demo/simulate', { balls }, await adminToken(server));
  assert.equal(answer.status, 200);
  return answer.body.balls;
}

/** Every commentary line a page has been sent, by seq. */
function linesOn(page: { balls: unknown[] }): Map<number, { seq: number; text: string; source: string }> {
  const lines = new Map<number, { seq: number; text: string; source: string }>();
  for (const message of page.balls as Message[]) if (message.type === 'commentary') for (const line of message.lines!) lines.set(line.seq, line);
  return lines;
}

test('our checks accept what the facts say and nothing more', () => {
  const facts = factsOf(FOUR);
  const { bowler, striker } = facts;
  assert.equal(problemWith(`${bowler} drops short and ${striker} pulls it away for 4!`, facts), null);
  assert.equal(problemWith(`Glorious from ${striker.split(' ')[0]}, ${facts.battingTeam} move to ${facts.score}.`, facts), null);
  const other = scriptFor(0).deliveries.map((d) => d.bowler).find((name) => name !== bowler && name !== striker && name !== facts.nonStriker)!;
  for (const [text, why] of [
    [`${striker} hits his 3rd four of the over`, /number 3/],
    [`${striker} races to a fifty with that four`, /fifty/],
    [`${other.split(' ')[1]} will be pleased with that`, /not in the facts/],
    [`${striker} is on a hat-trick of boundaries`, /hat-trick/],
    [`Best shot of his career from ${striker}`, /career/],
  ] as const) {
    assert.match(problemWith(text, facts) ?? 'accepted', why, text);
  }
  assert.equal(problemWith('He reaches fifty', {}, ['fifty']), null, 'a milestone the facts show is allowed');
});

test('every ball gets a line of commentary, sent after the ball and never holding it up', async (t) => {
  const ai = new FakeAi();
  ai.delayMs = 300;
  const server = await launch(t, 60_000, db, ai);
  const page = await watch(t, server, '&extras=1&since=0');
  const plain = await watch(t, server, '&since=0');

  const started = Date.now();
  const balls = await bowl(server, 5);
  await until(() => page.balls.filter((message) => (message as unknown as Message).type === 'ball').length >= 6, 'the balls');
  assert.ok(Date.now() - started < 1_000, 'the balls came straight away, before any commentary');
  await until(() => linesOn(page).size >= 6, 'a line for every ball');

  for (const ball of balls) {
    const line = linesOn(page).get(ball.seq)!;
    assert.equal(line.source, 'ai');
    assert.equal(line.text, `${ball.bowler} to ${ball.striker}: ${factsOf(ball).what}.`);
  }
  assert.ok(plain.balls.every((message) => (message as unknown as Message).type === 'ball'), 'plain connections get only balls');

  // A page that joins now gets every line so far, in one message.
  const later = await watch(t, server, '&extras=1');
  await until(() => linesOn(later).size >= 6, 'the lines so far, on joining');
});

test('lines the AI gets wrong, or can not write, are replaced with a plain line', async (t) => {
  const ai = new FakeAi();
  ai.commentary = (facts) => `${facts.striker} brings up 1000 runs for the season!`;
  const server = await launch(t, 60_000, db, ai);
  const page = await watch(t, server, '&extras=1&since=0');
  const [ball] = await bowl(server, 1);
  await until(() => linesOn(page).has(ball!.seq), 'the line');
  assert.deepEqual(linesOn(page).get(ball!.seq), { seq: ball!.seq, text: `${ball!.bowler} to ${ball!.striker}: ${factsOf(ball!).what}.`, source: 'plain' });

  ai.failing = true;
  const [next] = await bowl(server, 1);
  await until(() => linesOn(page).has(next!.seq), 'the line when the AI fails');
  assert.equal(linesOn(page).get(next!.seq)!.source, 'plain');
});

test('a line is written once and kept, so a restart or a replay of the script costs nothing', async (t) => {
  const ai = new FakeAi();
  const first = await launch(t, 60_000, db, ai);
  const page = await watch(t, first, '&extras=1&since=0');
  await bowl(first, 4);
  await until(() => linesOn(page).size >= 5, 'the lines');
  const written = ai.count('commentate');
  assert.equal(written, 5);
  await first.stop();

  const second = await launch(t, 60_000, db, ai);
  const again = await watch(t, second, '&extras=1&since=0');
  await until(() => linesOn(again).size >= 5, 'the saved lines');
  assert.ok([...linesOn(again).values()].every((line) => line.source === 'ai'));
  assert.equal(ai.count('commentate'), written, 'no line was written twice');
});

test('a ball whose line fails our checks is not sent to the AI again; one the AI failed on is', async () => {
  const [refused, failed] = [factsOf(SCRIPT[0]!), factsOf(SCRIPT[1]!)];
  const ai = new FakeAi();
  let failNext = true;
  ai.commentary = (facts) => {
    if (facts.ball === failed.ball && failNext) {
      failNext = false;
      throw new Error('The AI timed out');
    }
    // "Powerplay" is capitalised inside the sentence, but it isn't in the facts.
    return facts.ball === refused.ball ? `${facts.bowler} to ${facts.striker}, a tidy start to the Powerplay.` : `${facts.bowler} to ${facts.striker}: ${facts.what}.`;
  };
  const published: Line[] = [];
  const commentary = new Commentary(db, new AiGuard(ai), (_matchId, message) => published.push(...(message as { lines: Line[] }).lines));
  // The same two balls in three playings of the script, 48 minutes apart.
  const balls: Ball[] = [];
  for (let playing = 0; playing < 3; playing += 1) {
    for (const delivery of [SCRIPT[0]!, SCRIPT[1]!]) {
      const ball: Ball = { type: 'ball', matchId: 'demo', seq: balls.length + 1, loop: playing * SCRIPT_COUNT, at: '', ...delivery };
      balls.push(ball);
      commentary.add(ball);
      await until(() => published.length === balls.length, 'the line');
    }
  }
  await commentary.stop();
  const asked = (facts: { ball: string }) => ai.calls.filter((call) => (call.input as { ball: string }).ball === facts.ball).length;
  assert.equal(asked(refused), 1, 'the refused ball is asked about once, not once per playing');
  assert.equal(asked(failed), 2, 'the ball the AI failed on is asked about again');
  assert.deepEqual(published.map((line) => line.source), ['plain', 'plain', 'plain', 'ai', 'plain', 'ai']);

  // After a restart, the refused ball still gets the plain line: what is saved for it is never shown.
  const again = new Commentary(db, new AiGuard(ai), () => {});
  const match = new LiveMatch('demo', 'Demo', balls.slice(-2));
  await again.load(match);
  assert.deepEqual(again.linesFor(match), [plainLine(balls.at(-2)!), published.at(-1)]);
  assert.equal(ai.calls.length, 3);
});

test('each finished innings gets a headline and three highlights', async (t) => {
  const firstInnings = SCRIPT.filter((delivery) => delivery.innings === 1).length;
  const ai = new FakeAi();
  ai.summary = (facts) => {
    const batter = (facts.topBatters as { name: string; runs: number }[])[0]!;
    return { headline: `${facts.battingTeam} post ${facts.score}`, highlights: [`${batter.name} made ${batter.runs}`, 'A tidy effort in the field', 'Plenty to chase'] };
  };
  const server = await launch(t, 60_000, db, ai);
  const page = await watch(t, server, '&extras=1');
  // The server bowls the first ball itself when it starts.
  for (let left = firstInnings - 1; left > 0; left -= 60) await bowl(server, Math.min(60, left));

  await until(() => page.balls.some((message) => (message as unknown as Message).type === 'summary'), 'the summary');
  const summary = page.balls.find((message) => (message as unknown as Message).type === 'summary') as unknown as Message;
  const facts = inningsFacts(SCRIPT.slice(0, firstInnings).map((delivery, index) => ({ type: 'ball', matchId: 'demo', seq: index + 1, loop: 0, at: '', ...delivery })));
  assert.equal(summary.headline, `${facts.battingTeam} post ${facts.score}`);
  assert.equal((summary.highlights as string[]).length, 3);
  assert.equal(summary.source, 'ai');
  assert.deepEqual((await get(server, '/api/matches/demo/summaries')).body.summaries, [{ ...summary, type: undefined }].map(({ type, ...rest }) => rest));

  // Without the AI, the summary is written by our code from the same facts.
  const plain = plainSummary(facts);
  assert.ok(plain.headline.startsWith(`${facts.battingTeam} ${facts.score} in ${facts.overs} overs`));
  assert.equal(plain.highlights.length, 3);
});

test('numbers in words, names from outside the facts, and counts of earlier events are caught too', () => {
  const facts = factsOf(FOUR);
  const { striker } = facts;
  assert.ok(!numbersIn(facts).has('11') && !numbersIn(facts).has('12'));
  assert.equal(problemWith(`${striker} finds the rope, four more to ${facts.battingTeam}.`, facts), null, 'a four is in the facts');
  for (const [text, why] of [
    [`${striker} departs for eleven`, /eleven/],
    ['A dozen off the over already', /dozen/],
    [`Shades of Dhoni from ${striker}`, /Dhoni/],
    [`A Dhoni-style finish from ${striker}`, /Dhoni/],
    [`${striker} hits his second four of the over`, /second four/],
    ['Beaten twice now', /twice/],
  ] as const) {
    assert.match(problemWith(text, facts) ?? 'accepted', why, text);
  }
});

test('a summary may say 20 overs for 20.0, but not 19 for 19.2', () => {
  const asBalls = (loop: number) =>
    scriptFor(loop).deliveries.map((delivery, index) => ({ type: 'ball' as const, matchId: 'demo', seq: index + 1, loop, at: '2026-12-01T00:00:00.000Z', ...delivery }));
  const innings = [0, 1, 2, 3, 4].flatMap((loop) => [1, 2].map((number) => inningsFacts(asBalls(loop).filter((ball) => ball.innings === number))));
  const say = (facts: (typeof innings)[number], overs: string) => ({
    headline: `${facts.battingTeam} made ${facts.score} in ${overs} overs`,
    highlights: plainSummary(facts).highlights,
  });

  const full = innings.find((facts) => facts.overs === '20.0')!;
  assert.notEqual(checkedSummary(say(full, '20'), full), null);
  const short = innings.find((facts) => !facts.overs.endsWith('.0') && !numbersIn(facts).has(facts.overs.split('.')[0]!))!;
  assert.equal(checkedSummary(say(short, short.overs.split('.')[0]!), short), null);
  // A headline in title case reads as a list of names, and names must be in the facts.
  assert.equal(checkedSummary({ ...say(full, '20'), headline: `${full.battingTeam} Post ${full.score}` }, full), null);
});
