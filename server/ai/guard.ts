import type { MatchAi } from './types.ts';

export type Purpose = 'moderation' | 'commentary' | 'ask' | 'summary';

/** The longest we wait for each kind of answer. */
const TIMEOUT_MS: Record<Purpose, number> = { moderation: 8_000, commentary: 8_000, ask: 5_000, summary: 20_000 };

/**
 * The most calls per day, for each purpose. The site is public until 31 January, so the bill
 * must have a ceiling whatever visitors do: with Claude Opus 5.5, about $5 a day if someone
 * used up every limit. Commentary needs about 1,150 calls once (scripts/warmAi.ts does them
 * ahead of time); after that every line is reused. Past a limit, features use their fallback.
 */
const DAILY_CALLS: Record<Purpose, number> = { moderation: 1_000, commentary: 1_500, ask: 300, summary: 50 };

/** After this many failures in a row, the AI is left alone for a minute. */
const FAILURES_TO_PAUSE = 3;
const PAUSE_MS = 60_000;

/**
 * Every AI call goes through here. It gives up after a time limit, keeps to the daily limits,
 * and stops calling for a minute when the AI keeps failing, so a broken AI service costs
 * nothing and slows nothing. Callers get null instead of an error, and use their fallback.
 */
export class AiGuard {
  readonly #ai: MatchAi | null;
  readonly #dailyCalls: Record<Purpose, number>;
  #day = '';
  #calls: Record<Purpose, number> = { moderation: 0, commentary: 0, ask: 0, summary: 0 };
  #failuresInARow = 0;
  #pausedUntil = 0;

  constructor(ai: MatchAi | null, dailyCalls: Partial<Record<Purpose, number>> = {}) {
    this.#ai = ai;
    this.#dailyCalls = { ...DAILY_CALLS, ...dailyCalls };
  }

  /** Whether an AI is configured at all. */
  get enabled(): boolean {
    return this.#ai !== null;
  }

  /** Whether a call for this purpose would be made right now. */
  available(purpose: Purpose, now = Date.now()): boolean {
    this.#newDay(now);
    return this.#ai !== null && now >= this.#pausedUntil && this.#calls[purpose] < this.#dailyCalls[purpose];
  }

  async run<T>(purpose: Purpose, call: (ai: MatchAi, signal: AbortSignal) => Promise<T>): Promise<T | null> {
    if (!this.available(purpose)) return null;
    this.#calls[purpose] += 1;
    try {
      const result = await call(this.#ai!, AbortSignal.timeout(TIMEOUT_MS[purpose]));
      this.#failuresInARow = 0;
      return result;
    } catch (error) {
      this.#failuresInARow += 1;
      if (this.#failuresInARow === 1) console.error(`The AI failed (${purpose}). Using the fallback:`, (error as Error).message);
      if (this.#failuresInARow >= FAILURES_TO_PAUSE) {
        this.#pausedUntil = Date.now() + PAUSE_MS;
        this.#failuresInARow = 0;
      }
      return null;
    }
  }

  #newDay(now: number): void {
    const day = new Date(now).toISOString().slice(0, 10); // UTC
    if (day === this.#day) return;
    this.#day = day;
    this.#calls = { moderation: 0, commentary: 0, ask: 0, summary: 0 };
  }
}
