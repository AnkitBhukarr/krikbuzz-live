// Gives the AI each of its jobs once and prints what came back, how long it took, and
// whether our checks accept it. Run it after setting a new key or model, before the site
// depends on it. It makes 7 small calls: free with Gemini, a few cents with Claude. It needs
// GEMINI_API_KEY or ANTHROPIC_API_KEY, and AI_MODEL if the site sets one.
//
//   node scripts/checkAi.ts
import { chooseAi } from '../server/ai/choose.ts';
import { checkReading, normaliseQuestion } from '../server/ask.ts';
import { checkedLine, factsOf } from '../server/commentary.ts';
import { TEAMS, scriptFor } from '../server/matchScript.ts';
import { checkedSummary, inningsFacts } from '../server/summaries.ts';
import type { Ball } from '../shared/cricket.ts';

const ai = chooseAi();
if (!ai) throw new Error('Set GEMINI_API_KEY or ANTHROPIC_API_KEY first');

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
  const checked = checkedLine(answer, facts);
  return 'refused' in checked ? `our checks would not use it: ${checked.refused}` : null;
});
const several = balls.slice(0, 20).map(factsOf);
await check('commentary on 20 balls at once', (signal) => ai.commentateMany(several, signal), (answers) => {
  const problems = answers.flatMap((line, index) => {
    const checked = line === null ? { refused: 'left out' } : checkedLine(line, several[index]!);
    return 'refused' in checked ? [`ball ${index + 1}: ${checked.refused}`] : [];
  });
  // The site tries a refused ball twice more, so a few are fine.
  return problems.length > 5 ? `our checks would not use ${problems.length} of 20: ${problems.join('; ')}` : null;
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

console.log(failed === 0 ? '\nAll seven worked.' : `\n${failed} of 7 did not. The site still works: those features use their fallback.`);
process.exitCode = failed === 0 ? 0 : 1;
