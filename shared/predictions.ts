import { BALLS_PER_OVER, inningsFinished, matchResult, OVERS_PER_INNINGS, type Ball } from './cricket.ts';

// The rules of the prediction game. The server, the page and the tests all use these, so
// they can never disagree about what a prediction is worth.

export const BUCKETS = ['0-5', '6-10', '11+'] as const;
export type Bucket = (typeof BUCKETS)[number];

/** One over of one playing of the match. `over` counts from 0, like the balls do. */
export interface OverRef {
  loop: number;
  innings: 1 | 2;
  over: number;
}

export function bucketFor(runs: number): Bucket {
  return runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';
}

/**
 * 10 for the right bucket, 3 for the one next to it, 0 for the far end. "Next to it" works
 * both ways: if the over made 8 runs, 0-5 and 11+ were both one bucket off.
 */
export function pointsFor(predicted: Bucket, runs: number): 0 | 3 | 10 {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketFor(runs)));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

/** Which comes first: negative if a is before b. */
export function compareOvers(a: OverRef, b: OverRef): number {
  return a.loop - b.loop || a.innings - b.innings || a.over - b.over;
}

/** The first over nobody has bowled yet: the one fans can predict now. */
export function nextOver(last: Ball | undefined): OverRef {
  if (!last) return { loop: 0, innings: 1, over: 0 };
  // The match is over, so the next one starts with its first over.
  if (matchResult(last) !== null) return { loop: last.loop + 1, innings: 1, over: 0 };
  // Only the first innings can have finished here: the second one finishing ends the match.
  if (inningsFinished(last)) return { loop: last.loop, innings: 2, over: 0 };
  if (last.over < OVERS_PER_INNINGS - 1) return { loop: last.loop, innings: last.innings, over: last.over + 1 };
  // In the 20th over, the next over is in the next innings, or in the next match.
  if (last.innings === 1) return { loop: last.loop, innings: 2, over: 0 };
  return { loop: last.loop + 1, innings: 1, over: 0 };
}

export type OverState = { kind: 'complete'; runs: number } | { kind: 'void' } | { kind: 'open' };

/**
 * Whether an over can be scored yet, worked out from the balls we have.
 * - complete: its last ball was the 6th legal one, or ended the innings. Runs include extras.
 * - void: it will never be bowled, because a later over has started without it.
 * - open: it hasn't finished yet.
 */
export function overState(balls: readonly Ball[], over: OverRef): OverState {
  const inOver = balls.filter((ball) => ball.loop === over.loop && ball.innings === over.innings && ball.over === over.over);
  const last = inOver.at(-1);
  if (last && ((last.isLegal && last.ball === BALLS_PER_OVER) || inningsFinished(last))) {
    return { kind: 'complete', runs: inOver.reduce((sum, ball) => sum + ball.runs, 0) };
  }
  const oldest = balls[0];
  const passed = balls.some((ball) => compareOvers(ball, over) > 0);
  // Balls of a match two playings ago are no longer kept, so its overs can't be scored.
  if (passed || (oldest !== undefined && over.loop < oldest.loop)) return { kind: 'void' };
  return { kind: 'open' };
}
