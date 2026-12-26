import type { MatchAi } from './types.ts';

/** 'ahead' is commentary written before its balls are bowled, many balls to a call. */
export type Purpose = 'moderation' | 'commentary' | 'ahead' | 'ask' | 'summary';

/** The longest we wait for each kind of answer. */
const TIMEOUT_MS: Record<Purpose, number> = { moderation: 8_000, commentary: 8_000, ahead: 45_000, ask: 5_000, summary: 20_000 };

/**
 * The most calls per day, for each purpose. The site is public until 31 January, so the use
 * must have a ceiling whatever visitors do: a free plan has a daily limit of its own, and a paid
 * one has a bill. Writing all the commentary ahead takes about 60 calls once, and after that
 * every line is reused. Chat and Ask share one Gemini model's 500 free requests a day, and
 * commentary and summaries share another's. Past a limit, features use their fallback.
 */
const DAILY_CALLS: Record<Purpose, number> = { moderation: 350, commentary: 300, ahead: 100, ask: 150, summary: 50 };

/**
 * A ball comes every 2.5 seconds, so commentary alone could use up a free plan's calls for each
 * minute, and leave none for judging chat. Balls past this limit get a plain line.
 */
const COMMENTARY_PER_MINUTE = 8;

/** After this many failures in a row, the AI is left alone for a minute. */
const FAILURES_TO_PAUSE = 3;
const PAUSE_MS = 60_000;

const noCalls = (): Record<Purpose, number> => ({ moderation: 0, commentary: 0, ahead: 0, ask: 0, summary: 0 });

/**
 * Every AI call goes through here. It gives up after a time limit, keeps to the daily limits,
 * and stops calling for a minute when the AI keeps failing, so a broken AI service costs
 * nothing and slows nothing. Callers get null instead of an error, and use their fallback.
 */
export class AiGuard {
  readonly #ai: MatchAi | null;
  readonly #dailyCalls: Record<Purpose, number>;
  #day = '';
  #calls: Record<Purpose, number> = noCalls();
  #minute = 0;
  #commentaryThisMinute = 0;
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
    this.#resetCounts(now);
    if (purpose === 'commentary' && this.#commentaryThisMinute >= COMMENTARY_PER_MINUTE) return false;
    return this.#ai !== null && now >= this.#pausedUntil && this.#calls[purpose] < this.#dailyCalls[purpose];
  }

  async run<T>(purpose: Purpose, call: (ai: MatchAi, signal: AbortSignal) => Promise<T>): Promise<T | null> {
    if (!this.available(purpose)) return null;
    this.#calls[purpose] += 1;
    if (purpose === 'commentary') this.#commentaryThisMinute += 1;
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

  /** Counting starts again each minute, and each day. */
  #resetCounts(now: number): void {
    const minute = Math.floor(now / 60_000);
    if (minute !== this.#minute) {
      this.#minute = minute;
      this.#commentaryThisMinute = 0;
    }
    const day = new Date(now).toISOString().slice(0, 10); // UTC
    if (day === this.#day) return;
    this.#day = day;
    this.#calls = noCalls();
  }
}
