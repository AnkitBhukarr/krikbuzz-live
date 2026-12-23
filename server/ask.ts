import { Router } from 'express';
import type { AiGuard } from './ai/guard.ts';
import { INTENTS, type Intent, type QuestionReading } from './ai/types.ts';
import { answerFor, REFUSAL } from './answers.ts';
import { clientAddress, optionalUser, readText, refuse, tooMany } from './auth.ts';
import type { LiveMatch } from './liveMatch.ts';
import { TEAMS } from './matchScript.ts';
import { bodyOf } from './predictions.ts';
import { SlidingWindow } from './rateLimit.ts';
import type { TokenUser, Tokens } from './tokens.ts';

const MAX_QUESTION = 300;
const NO_AI =
  "Sorry, I can't answer that right now. Try asking about the score, the top scorer, a player's runs or a bowler's figures.";

const CAST = { teams: TEAMS.map((team) => team.name), players: TEAMS.flatMap((team) => team.players) };

// The common questions, answered with no AI at all: free, instant, and working when the AI is
// down. Each must match the whole question, so "who will be the top scorer in the IPL?" doesn't.
const AT_THE_END = '(?: (?:so far|now|right now|currently|at the moment|in this match|in the match|of the match|today))?';
const PATTERNS: [RegExp, Intent][] = [
  [`(?:who(?: is|s)? )?(?:the )?(?:top|highest|leading|best) (?:run )?(?:scorer|run getter|batter|batsman)`, 'top_batters'],
  [`who(?: has)? (?:scored|made) (?:the )?most runs`, 'top_batters'],
  [`(?:who(?: is|s)? )?(?:the )?(?:top|leading|best|highest) (?:wicket taker|wickettaker|bowler)`, 'top_bowlers'],
  [`who(?: has)? (?:taken|took) (?:the )?most wickets`, 'top_bowlers'],
  [`(?:what(?: is|s)? )?(?:the )?(?:current |live )?score`, 'score'],
  [`how many wickets(?: have fallen| are down| down| have gone)?`, 'wickets'],
  [`(?:what(?: is|s)? )?(?:the )?(?:target|required run rate|required rate|asking rate)`, 'chase'],
  [`(?:how many )?runs (?:are )?(?:needed|required|to win)`, 'chase'],
  [`who(?: is|s)? (?:batting|bowling|at the crease|on strike)`, 'current_players'],
  [`who won(?: the)? (?:last|previous) (?:match|game)`, 'result'],
].map(([pattern, intent]) => [new RegExp(`^${pattern}${AT_THE_END}$`), intent as Intent]);

export class Ask {
  readonly #ai: AiGuard;
  /** What each question was about, so the AI reads a question only once. */
  readonly #readings = new Map<string, QuestionReading>();
  // Any question: cheap, but not free.
  readonly #questions = new SlidingWindow(30, 60_000);
  // Questions that need the AI: these cost money.
  readonly #aiPerMinute = new SlidingWindow(10, 60_000);
  readonly #aiPerDay = new SlidingWindow(100, 24 * 60 * 60_000);

  constructor(ai: AiGuard) {
    this.#ai = ai;
  }

  /** `asker` is a user id or, for someone not signed in, an IP address. */
  async ask(match: LiveMatch, question: string, asker: string): Promise<{ status: number; body: object; waitMs?: number }> {
    const wait = this.#questions.take(asker);
    if (wait > 0) return { status: 429, waitMs: wait, body: {} };

    const key = normaliseQuestion(question);
    let reading = readingFromPattern(key) ?? this.#readings.get(key);
    if (!reading) {
      if (!this.#ai.available('ask')) return { status: 200, body: { answer: NO_AI, refused: true, asOf: null } };
      const limited = Math.max(this.#aiPerMinute.wait(asker), this.#aiPerDay.wait(asker));
      if (limited > 0) return { status: 429, waitMs: limited, body: {} };
      this.#aiPerMinute.add(asker);
      this.#aiPerDay.add(asker);

      const answer = await this.#ai.run('ask', (ai, signal) => ai.readQuestion(question, CAST, signal));
      if (!answer) return { status: 200, body: { answer: NO_AI, refused: true, asOf: null } };
      reading = checkReading(answer);
      if (this.#readings.size >= 5_000) this.#readings.clear();
      this.#readings.set(key, reading);
    }
    return { status: 200, body: answerFor(reading, match) };
  }
}

/** POST /:id/ask, mounted at /api/matches. Anyone can ask; a token only changes whose limit counts. */
export function askRoutes(matches: Map<string, LiveMatch>, ask: Ask, tokens: Tokens): Router {
  const router = Router();
  router.post('/:id/ask', optionalUser(tokens), async (req, res) => {
    const match = matches.get(req.params.id as string);
    if (!match) return refuse(res, 404, 'Match not found');
    const body = bodyOf(req.body);
    const question = readText(body.question ?? body.q ?? body.text ?? body.message)?.trim();
    if (!question || [...question].length > MAX_QUESTION) {
      return refuse(res, 400, `question must be 1 to ${MAX_QUESTION} characters`);
    }
    const user = res.locals.user as TokenUser | undefined;
    const answer = await ask.ask(match, question, user ? `user:${user.id}` : `ip:${clientAddress(req)}`);
    if (answer.status === 429) return tooMany(res, answer.waitMs ?? 1000, 'Too many questions. Try again in a moment.');
    res.status(answer.status).json(answer.body);
  });
  return router;
}

/** Lower case, "who's" as "whos", anything else that isn't a letter or digit as a space. */
export function normaliseQuestion(question: string): string {
  return question
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, MAX_QUESTION);
}

function readingFromPattern(key: string): QuestionReading | null {
  const found = PATTERNS.find(([pattern]) => pattern.test(key));
  return found ? { intent: found[1], player: null, team: null } : null;
}

/** Only what we know survives: an intent from our list, and a player or team from this match. */
function checkReading(reading: QuestionReading): QuestionReading {
  const intent = (INTENTS as readonly string[]).includes(reading.intent) ? reading.intent : 'unanswerable';
  const player = CAST.players.includes(reading.player ?? '') ? reading.player : null;
  const team = CAST.teams.includes(reading.team ?? '') ? reading.team : null;
  if (intent === 'player' && !player) return { intent: 'unanswerable', player: null, team: null };
  return { intent, player, team };
}

export { REFUSAL };
