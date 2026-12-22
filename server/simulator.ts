import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { Ball } from '../shared/cricket.ts';
import type { BallStore } from './ballStore.ts';
import type { LiveMatch } from './liveMatch.ts';
import { scriptFor } from './matchScript.ts';

/** After a failed save, try again this soon. */
const RETRY_MS = 250;

interface SimulatorOptions {
  match: LiveMatch;
  store: BallStore;
  intervalMs: number;
  onBall: (ball: Ball) => void;
}

/**
 * Bowls one ball every `intervalMs`, forever. Each ball is saved first and sent to fans
 * second, so anything a fan has seen can always be replayed.
 *
 * What comes next is worked out from the balls bowled so far. There is no separate counter
 * that could stop agreeing with them after a failed save or a restart.
 */
export class Simulator {
  readonly #options: SimulatorOptions;
  readonly #stopping = new AbortController();
  #running: Promise<void> | undefined;

  constructor(options: SimulatorOptions) {
    this.#options = options;
  }

  start(): void {
    this.#running = this.#run();
  }

  async stop(): Promise<void> {
    this.#stopping.abort();
    await this.#running;
  }

  async #run(): Promise<void> {
    let failing = false;
    while (true) {
      // After a failure, wait at least RETRY_MS, so a broken database isn't asked flat out.
      const wait = failing ? Math.max(this.#untilNextBall(), RETRY_MS) : this.#untilNextBall();
      const carryOn = await this.#wait(wait);
      if (!carryOn) return;
      try {
        await this.#bowl();
        failing = false;
      } catch (error) {
        // Fans are only sent saved balls, so nobody has seen this one and it's safe to try again.
        if (!failing) console.error('Could not bowl the next ball. Trying again until it works:', error);
        failing = true;
      }
    }
  }

  /** Sleep, then say whether to carry on. Stopping the server ends the sleep early. */
  async #wait(ms: number): Promise<boolean> {
    const { signal } = this.#stopping;
    await sleep(ms, undefined, { signal }).catch(() => {});
    return !signal.aborted;
  }

  /**
   * Counting from when the last ball was bowled means a slow save doesn't push later balls
   * back, and two servers running side by side keep the same time.
   */
  #untilNextBall(): number {
    const { match, intervalMs } = this.#options;
    if (!match.last) return 0;
    const ms = Date.parse(match.last.at) + intervalMs - Date.now();
    return Math.min(Math.max(ms, 0), intervalMs); // never longer, even if a clock was wrong
  }

  async #bowl(): Promise<void> {
    const { match, store, onBall } = this.#options;
    const ball = this.#nextBall();
    const saved = await store.insert(ball);
    // If that seq was taken, another server got there first, which happens during a deploy.
    // Its balls are the real ones, so send those instead of ours.
    const newBalls = saved ? [ball] : await store.ballsAfter(match.id, ball.seq - 1);
    for (const next of newBalls) {
      match.add(next);
      onBall(next);
    }

    const firstKept = match.forgetOldMatches();
    if (firstKept !== null) {
      // The ball is already saved and sent, so a failed clean-up is not a failed ball.
      // Anything left behind goes with the next match's clean-up.
      await store.deleteBefore(match.id, firstKept).catch((error) => console.error('Could not delete old balls:', error));
    }
  }

  #nextBall(): Ball {
    const { match } = this.#options;
    const { last } = match;
    let loop = last?.loop ?? 0;
    let position = match.current.length;
    if (last) {
      const { deliveries } = scriptFor(loop);
      // If a new version of the code changed this script, the scores won't agree, and the
      // match can't be finished properly. Start the next one, as we do when a match ends.
      const onScript = isDeepStrictEqual(deliveries[position - 1]?.score, last.score);
      if (!onScript || position === deliveries.length) {
        loop += 1;
        position = 0;
      }
    }
    return {
      type: 'ball',
      matchId: match.id,
      seq: (last?.seq ?? 0) + 1,
      loop,
      at: new Date().toISOString(),
      ...scriptFor(loop).deliveries[position]!,
    };
  }
}
