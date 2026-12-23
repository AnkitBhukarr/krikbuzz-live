// Gives the AI each of its four jobs once and prints what came back, how long it took, and
// whether our checks accept it. Run it after setting a new key or model, before the site
// depends on it. It makes 6 small calls, which cost a few cents. It needs ANTHROPIC_API_KEY,
// and AI_MODEL if the site sets one.
//
//   node scripts/checkAi.ts
import { ClaudeAi } from '../server/ai/claude.ts';
import { oneLine, problemWith } from '../server/ai/checks.ts';
import { checkReading, normaliseQuestion } from '../server/ask.ts';
import { factsOf } from '../server/commentary.ts';
import { TEAMS, scriptFor } from '../server/matchScript.ts';
import { checkedSummary, inningsFacts } from '../server/summaries.ts';
import type { Ball } from '../shared/cricket.ts';

if (!process.env.ANTHROPIC_API_KEY) throw new Error('Set ANTHROPIC_API_KEY first');
const ai = new ClaudeAi(process.env.AI_MODEL || undefined);

// The first scripted match, as the balls the site stores.
const balls: Ball[] = scriptFor(0).deliveries.map((delivery, index) => ({
  type: 'ball',
  matchId: 'demo',
  seq: index + 1,
  loop: 0,
  at: new Date().toISOString(),
  ...delivery,
}));
const cast = { teams: TEAMS.map((team) => team.name), players: TEAMS.flatMap((team) => team.players) };
const wicket = balls.find((ball) => ball.wicket)!;

let failed = 0;
/** Runs one job, and prints its answer and anything wrong with it. */
async function check<T>(job: string, call: (signal: AbortSignal) => Promise<T>, problemIn: (answer: T) => string | null) {
  const startedAt = Date.now();
  try {
    const answer = await call(AbortSignal.timeout(30_000));
    const problem = problemIn(answer);
    if (problem) failed += 1;
    console.log(`${problem ? 'NOT OK' : 'ok    '} ${job} (${Date.now() - startedAt} ms): ${JSON.stringify(answer)}${problem ? `\n       ${problem}` : ''}`);
  } catch (error) {
    failed += 1;
    console.log(`FAILED ${job} (${Date.now() - startedAt} ms): ${(error as Error).message}`);
  }
}

await check('moderation, cricket talk', (signal) => ai.moderate('What a shot! Drop that bowler, he is useless today', signal), (answer) =>
  answer.allowed ? null : 'expected it to be allowed',
);
await check('moderation, abuse', (signal) => ai.moderate('you are a pathetic loser, everyone hates you, just disappear', signal), (answer) =>
  answer.allowed ? 'expected it to be blocked' : null,
);
const facts = factsOf(wicket);
await check('commentary on a wicket', (signal) => ai.commentate(facts, signal), (answer) => {
  const line = oneLine(answer, 160);
  if (!line) return 'an empty line';
  const problem = problemWith(line, facts);
  return problem && `our checks would not use it: ${problem}`;
});
// The server sends the AI the question as it normalised it, so this does too.
const ours = TEAMS[0].players[0]!;
const question = normaliseQuestion(`How has ${ours} batted today?`);
await check('reading a question', (signal) => ai.readQuestion(question, cast, signal), (answer) =>
  checkReading(answer).player === ours ? null : `expected it to name ${ours}, as listed`,
);
const outsider = normaliseQuestion('How many sixes has Virat Kohli hit?');
await check('a question about another player', (signal) => ai.readQuestion(outsider, cast, signal), (answer) =>
  checkReading(answer).intent === 'unanswerable' ? null : 'expected a refusal: he is not in this match',
);
const innings = inningsFacts(balls.filter((ball) => ball.innings === 1));
await check('innings summary', (signal) => ai.summarizeInnings(innings, signal), (answer) =>
  checkedSummary(answer, innings) ? null : 'our checks would not use it (the reason is printed above)',
);

console.log(failed === 0 ? '\nAll six worked.' : `\n${failed} of 6 did not. The site still works: those features use their fallback.`);
process.exitCode = failed === 0 ? 0 : 1;
