/**
 * "At most `limit` events in any `windowMs`", counted separately for each key, such as a
 * user id or an IP address. It keeps the times of recent events only, and nothing in it
 * waits, so in Node two requests can never be counted at the same moment. A caller that
 * checks with wait() and counts later with add() must not await in between, or requests
 * arriving together all pass the check before any of them is counted.
 */
export class SlidingWindow {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #times = new Map<string, number[]>();

  constructor(limit: number, windowMs: number) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  /** Count one event, unless the limit is reached. Returns how many ms to wait, or 0 if it was counted. */
  take(key: string, now = Date.now()): number {
    const wait = this.wait(key, now);
    if (wait === 0) this.add(key, now);
    return wait;
  }

  /** How many ms until one more event is allowed, without counting anything. */
  wait(key: string, now = Date.now()): number {
    const recent = this.#recent(key, now);
    return recent.length < this.#limit ? 0 : recent[0]! + this.#windowMs - now;
  }

  /** Count an event without checking the limit, such as a wrong password. */
  add(key: string, now = Date.now()): void {
    const recent = this.#recent(key, now);
    recent.push(now);
    this.#times.set(key, recent);
    // Someone trying millions of different keys must not fill the memory.
    if (this.#times.size > 50_000) this.#sweep(now);
  }

  forget(key: string): void {
    this.#times.delete(key);
  }

  #recent(key: string, now: number): number[] {
    return (this.#times.get(key) ?? []).filter((time) => now - time < this.#windowMs);
  }

  #sweep(now: number): void {
    for (const [key, times] of this.#times) {
      if (now - times.at(-1)! >= this.#windowMs) this.#times.delete(key);
    }
    if (this.#times.size > 50_000) this.#times.clear();
  }
}
