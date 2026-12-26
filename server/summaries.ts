import { createHash } from 'node:crypto';
import { buildScorecard, formatOvers, inningsFinished, matchResult, plural, type Ball } from '../shared/cricket.ts';
import type { AiGuard } from './ai/guard.ts';
import { oneLine, problemWith, withCapitals } from './ai/checks.ts';
import type { Db } from './db.ts';
import type { LiveMatch } from './liveMatch.ts';

export interface Summary {
  matchId: string;
  loop: number;
  innings: number;
  headline: string;
  highlights: string[];
  source: 'ai' | 'plain';
}

/** The facts of one finished innings, from its balls. The AI is told these and nothing else. */
export function inningsFacts(balls: readonly Ball[]) {
  const innings = buildScorecard(balls)[0]!;
  const last = balls.at(-1)!;
  const batters = [...innings.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls).slice(0, 3);
  const bowlers = [...innings.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs).slice(0, 3);
  return {
    innings: innings.number,
    battingTeam: innings.battingTeam,
    bowlingTeam: innings.bowlingTeam,
    score: `${innings.runs}/${innings.wickets}`,
    overs: formatOvers(innings.legalBalls),
    extras: innings.extras,
    fours: innings.batters.reduce((sum, line) => sum + line.fours, 0),
    sixes: innings.batters.reduce((sum, line) => sum + line.sixes, 0),
    target: innings.target,
    result: matchResult(last),
    topBatters: batters.map((line) => ({ name: line.name, runs: line.runs, balls: line.balls, fours: line.fours, sixes: line.sixes, out: line.out ?? 'not out' })),
    topBowlers: bowlers.map((line) => ({ name: line.name, wickets: line.wickets, runs: line.runs, overs: formatOvers(line.legalBalls) })),
  };
}
type Facts = ReturnType<typeof inningsFacts>;

/** The summary our own code writes when the AI is off, failing, or wrong. */
export function plainSummary(facts: Facts): Pick<Summary, 'headline' | 'highlights'> {
  const [batter] = facts.topBatters;
  const [bowler] = facts.topBowlers;
  return {
    headline: `${facts.battingTeam} ${facts.score} in ${facts.overs} overs${facts.result ? `: ${facts.result}` : ''}`,
    highlights: [
      batter ? `${batter.name} top-scored with ${batter.runs} off ${plural(batter.balls, 'ball')}.` : 'Nobody scored off the bat.',
      bowler ? `${bowler.name} took ${bowler.wickets} for ${bowler.runs} in ${bowler.overs} overs.` : 'Nobody bowled.',
      `${plural(facts.fours, 'four')}, ${facts.sixes} ${facts.sixes === 1 ? 'six' : 'sixes'} and ${plural(facts.extras, 'extra')} in the innings.`,
    ],
  };
}

/**
 * A headline and three highlights for each finished innings (the brief's G2), sent to pages that
 * asked for extras as { type: 'summary', ... } and kept for the match being played and the one before.
 */
export class Summaries {
  readonly #db: Db;
  readonly #ai: AiGuard;
  readonly #publish: (matchId: string, message: object) => void;
  readonly #kept = new Map<string, Summary[]>();
  readonly #working = new Set<Promise<void>>();

  constructor(db: Db, ai: AiGuard, publish: (matchId: string, message: object) => void) {
    this.#db = db;
    this.#ai = ai;
    this.#publish = publish;
  }

  /** At start-up: summaries for innings that finished before. */
  async load(match: LiveMatch): Promise<void> {
    for (const ball of match.balls) if (inningsFinished(ball)) await this.#make(match, ball, false);
  }

  /** The summaries of the match being played now and the one before, oldest first. */
  for(match: LiveMatch): Summary[] {
    const loop = match.last?.loop ?? 0;
    return (this.#kept.get(match.id) ?? []).filter((summary) => summary.loop >= loop - 1);
  }

  /** Called after each ball has been sent to fans. */
  add(match: LiveMatch, ball: Ball): void {
    if (!inningsFinished(ball)) return;
    const job: Promise<void> = this.#make(match, ball, true)
      .catch((error) => console.error('Could not summarize the innings:', error))
      .finally(() => this.#working.delete(job));
    this.#working.add(job);
  }

  async stop(): Promise<void> {
    await Promise.all(this.#working);
  }

  async #make(match: LiveMatch, last: Ball, askAi: boolean): Promise<void> {
    const balls = match.balls.filter((ball) => ball.loop === last.loop && ball.innings === last.innings && ball.seq <= last.seq);
    if (balls.length === 0) return;
    const facts = inningsFacts(balls);
    const key = `summary:${createHash('sha256').update(JSON.stringify(facts)).digest('hex')}`;

    const [saved] = await this.#db.query<{ value: Pick<Summary, 'headline' | 'highlights'> }>('SELECT value FROM ai_texts WHERE key = $1', [key]);
    let written = saved?.value ?? null;
    if (!written && askAi) {
      const answer = await this.#ai.run('summary', (ai, signal) => ai.summarizeInnings(facts, signal));
      written = answer ? checkedSummary(answer, facts) : null;
      if (written) {
        await this.#db.query('INSERT INTO ai_texts (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING', [key, JSON.stringify(written)]);
      }
    }
    if (written) {
      const { headline, highlights } = written;
      written = { headline: withCapitals(headline, facts), highlights: highlights.map((highlight) => withCapitals(highlight, facts)) };
    }
    const summary: Summary = {
      matchId: match.id,
      loop: last.loop,
      innings: last.innings,
      ...(written ?? plainSummary(facts)),
      source: written ? 'ai' : 'plain',
    };
    const others = (this.#kept.get(match.id) ?? []).filter((kept) => kept.loop !== summary.loop || kept.innings !== summary.innings);
    this.#kept.set(match.id, [...others, summary].filter((kept) => kept.loop >= summary.loop - 1));
    if (askAi) this.#publish(match.id, { type: 'summary', ...summary });
  }
}

/** The AI's summary, if it passes every check: three highlights, short lines, only facts. */
export function checkedSummary(answer: { headline: unknown; highlights: unknown }, facts: Facts): Pick<Summary, 'headline' | 'highlights'> | null {
  if (typeof answer.headline !== 'string' || !Array.isArray(answer.highlights) || answer.highlights.length !== 3) return null;
  const headline = oneLine(answer.headline, 100);
  const highlights = answer.highlights.map((highlight) => (typeof highlight === 'string' ? oneLine(highlight, 180) : null));
  if (!headline || highlights.some((highlight) => highlight === null)) return null;
  const allowed = [
    ...(facts.topBatters.some((line) => line.runs >= 50) ? ['fifty'] : []),
    ...(facts.topBatters.some((line) => line.runs >= 100) ? ['hundred'] : []),
    ...(facts.topBowlers.some((line) => line.wickets >= 5) ? ['five-for'] : []),
  ];
  for (const text of [headline, ...highlights]) {
    const overs = oversChecked(text!, facts);
    const problem = overs.problem ?? problemWith(overs.text, facts, allowed);
    if (problem) {
      console.warn(`Innings summary not used: ${problem}.`);
      return null;
    }
  }
  return { headline, highlights: highlights as string[] };
}

/** Overs a summary may write as a word: a bowler's one to four, and an innings' twenty. */
const OVERS_IN_WORDS: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', twenty: '20' };

/**
 * Each "N overs" must be the innings' overs or a bowler's. A whole number may leave out ".0",
 * so "20 overs", "a 20-over total" and "twenty overs" are right for 20.0, and "4 overs" or "his
 * four overs" for 4.0, but "19 overs" is wrong for 19.2 and "20 overs" for 18.2. Each one is
 * then written as the facts write it, so the rest of the text is checked against the facts alone.
 */
function oversChecked(text: string, facts: Facts): { text: string; problem: string | null } {
  const overs = [facts.overs, ...facts.topBowlers.map((line) => line.overs)];
  let problem: string | null = null;
  const written = text.replace(/\b(\d+(?:\.\d)?|one|two|three|four|twenty)([ -]overs?)\b/gi, (phrase, said: string, word: string) => {
    const number = OVERS_IN_WORDS[said.toLowerCase()] ?? said;
    const value = overs.find((one) => one === number || one === `${number}.0`);
    if (!value) problem ??= `"${phrase}" is not in the facts`;
    return `${value ?? number}${word}`;
  });
  return { text: written, problem };
}
