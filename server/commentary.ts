import { createHash } from 'node:crypto';
import { describeBall, OVERS_PER_INNINGS, BALLS_PER_OVER, type Ball, type Delivery } from '../shared/cricket.ts';
import type { AiGuard } from './ai/guard.ts';
import { oneLine, problemWith } from './ai/checks.ts';
import type { Db } from './db.ts';
import type { LiveMatch } from './liveMatch.ts';

export interface Line {
  seq: number;
  text: string;
  /** 'ai' if the AI wrote it and it passed our checks; 'plain' if our code wrote it. */
  source: 'ai' | 'plain';
}

/** AI calls at the same time. A ball comes every 2.5 s, and a line takes about 1 to 3 s. */
const AT_ONCE = 2;
/** Balls waiting for a line. Past this (an admin bowling 60 at once), the oldest get a plain line. */
const MAX_WAITING = 20;
const MAX_LENGTH = 160;

/**
 * Everything the AI is told about a ball, taken from that ball alone. The same delivery in a
 * later playing of the same script gives the same facts, so the AI is asked about it once and
 * what it answered is reused.
 */
export function factsOf(ball: Delivery) {
  const chasing = ball.target !== null;
  return {
    ball: `${ball.over}.${ball.ball}`,
    innings: ball.innings,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    bowler: ball.bowler,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    what: describeBall(ball),
    batRuns: ball.batRuns,
    extras: ball.extras,
    extraType: ball.extraType,
    wicket: ball.wicket,
    score: `${ball.score.runs}/${ball.score.wickets}`,
    overs: ball.score.overs,
    target: ball.target,
    runsNeeded: chasing ? Math.max(0, ball.target! - ball.score.runs) : null,
    ballsLeft: chasing ? OVERS_PER_INNINGS * BALLS_PER_OVER - ball.score.legalBalls : null,
  };
}

/** The line our own code writes, when the AI is off, slow to start, failing, or wrong. */
export function plainLine(ball: Ball): Line {
  return { seq: ball.seq, text: `${ball.bowler} to ${ball.striker}: ${describeBall(ball)}.`, source: 'plain' };
}

/** Where a ball's line is saved. The same facts, in any playing of the script, share it. */
export function keyOf(facts: object): string {
  return `commentary:${createHash('sha256').update(JSON.stringify(facts)).digest('hex')}`;
}

/**
 * What we save for a ball once the AI has answered: its line if it passes our checks, or else
 * the reason it was refused. Either way the AI is not asked about that ball again, and a
 * refused ball keeps our plain line. A refusal has no `text`, so it is never shown as AI text.
 */
export function checkedLine(answer: string, facts: object): { text: string } | { refused: string } {
  const line = oneLine(answer, MAX_LENGTH);
  if (line === null) return { refused: 'no usable line' };
  const problem = problemWith(line, facts);
  return problem ? { refused: problem } : { text: line };
}

/**
 * One line of commentary for every ball. It starts only after the ball has gone to every fan,
 * and runs beside the feed, so a slow or broken AI can never hold up a ball. Each line is sent
 * to pages that asked for extras as { type: 'commentary', matchId, lines: [{ seq, text, source }] }.
 */
export class Commentary {
  readonly #db: Db;
  readonly #ai: AiGuard;
  readonly #publish: (matchId: string, message: object) => void;
  /** Lines for the balls in memory, by match and seq. */
  readonly #lines = new Map<string, Map<number, Line>>();
  /**
   * By key: the AI's line for a ball, or null where our checks refused it. The scripts repeat,
   * so this stops growing at about 1,200.
   */
  readonly #written = new Map<string, string | null>();
  readonly #waiting: Ball[] = [];
  readonly #working = new Set<Promise<void>>();
  #stopped = false;

  constructor(db: Db, ai: AiGuard, publish: (matchId: string, message: object) => void) {
    this.#db = db;
    this.#ai = ai;
    this.#publish = publish;
  }

  /** At start-up: lines for the balls already bowled. The AI is not asked about old balls. */
  async load(match: LiveMatch): Promise<void> {
    const balls = match.current;
    const keys = balls.map((ball) => keyOf(factsOf(ball)));
    const rows = await this.#db.query<{ key: string; text: string | null }>(
      `SELECT key, value->>'text' AS text FROM ai_texts WHERE key = ANY($1)`,
      [keys],
    );
    for (const row of rows) this.#written.set(row.key, row.text);
    for (const [index, ball] of balls.entries()) {
      const text = this.#written.get(keys[index]!);
      this.#keep(ball, text ? { seq: ball.seq, text, source: 'ai' } : plainLine(ball));
    }
  }

  /** Every line for the match being played now, oldest first. */
  linesFor(match: LiveMatch): Line[] {
    const lines = this.#lines.get(match.id);
    if (!lines) return [];
    return match.current.flatMap((ball) => lines.get(ball.seq) ?? []);
  }

  /** Called after each ball has been sent to fans. */
  add(ball: Ball): void {
    if (this.#stopped) return;
    this.#waiting.push(ball);
    while (this.#waiting.length > MAX_WAITING) this.#finish(this.#waiting.shift()!, null);
    this.#next();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#waiting.length = 0;
    await Promise.all(this.#working);
  }

  #next(): void {
    while (this.#working.size < AT_ONCE && this.#waiting.length > 0) {
      const ball = this.#waiting.shift()!;
      const job: Promise<void> = this.#write(ball)
        .catch((error) => {
          console.error('Could not write commentary:', error);
          this.#finish(ball, null);
        })
        .finally(() => {
          this.#working.delete(job);
          if (!this.#stopped) this.#next();
        });
      this.#working.add(job);
    }
  }

  async #write(ball: Ball): Promise<void> {
    const facts = factsOf(ball);
    const key = keyOf(facts);
    // The AI's line, null if our checks refused it, or undefined if the AI hasn't answered yet.
    let text = this.#written.get(key);
    if (text === undefined) {
      const [saved] = await this.#db.query<{ text: string | null }>(`SELECT value->>'text' AS text FROM ai_texts WHERE key = $1`, [key]);
      text = saved?.text;
    }
    if (text === undefined) {
      const answer = await this.#ai.run('commentary', (ai, signal) => ai.commentate(facts, signal));
      // No answer means the AI is off, slow or failing. Nothing is saved, so it is asked again next time.
      if (answer !== null) {
        const checked = checkedLine(answer, facts);
        if ('refused' in checked) console.warn(`Commentary for ball ${ball.seq} not used: ${checked.refused}.`);
        text = 'text' in checked ? checked.text : null;
        await this.#db.query(`INSERT INTO ai_texts (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING`, [
          key,
          JSON.stringify(checked),
        ]);
      }
    }
    if (text !== undefined) this.#written.set(key, text);
    this.#finish(ball, text ? { seq: ball.seq, text, source: 'ai' } : null);
  }

  /** Keep and send a ball's line: the AI's, or a plain one. */
  #finish(ball: Ball, line: Line | null): void {
    const kept = this.#keep(ball, line ?? plainLine(ball));
    this.#publish(ball.matchId, { type: 'commentary', matchId: ball.matchId, lines: [kept] });
  }

  #keep(ball: Ball, line: Line): Line {
    let lines = this.#lines.get(ball.matchId);
    if (!lines) this.#lines.set(ball.matchId, (lines = new Map()));
    lines.set(ball.seq, line);
    // Two matches at most are in memory (about 500 balls), so drop lines well behind that.
    if (lines.size > 1_000) for (const seq of [...lines.keys()].slice(0, 500)) lines.delete(seq);
    return line;
  }
}
