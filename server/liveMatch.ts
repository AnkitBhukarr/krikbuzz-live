import { matchResult, type Ball } from '../shared/cricket.ts';

/**
 * A match held in memory: the one being played now, and the one before it. The database
 * holds the same balls, and they are loaded from there when the server starts. Fans are
 * always answered from memory, so a crowd arriving at once never waits for the database.
 */
export class LiveMatch {
  readonly id: string;
  readonly name: string;
  /** Oldest first. Only add and forgetOldMatches change it. */
  balls: Ball[];

  constructor(id: string, name: string, balls: Ball[]) {
    this.id = id;
    this.name = name;
    this.balls = balls;
  }

  get last(): Ball | undefined {
    return this.balls.at(-1);
  }

  /** Every ball so far of the match being played now. */
  get current(): Ball[] {
    return this.balls.filter((ball) => ball.loop === this.last?.loop);
  }

  /** Who won the match before this one. */
  get previousResult(): string | null {
    const before = this.balls.findLast((ball) => ball.loop !== this.last?.loop);
    return before ? matchResult(before) : null;
  }

  ballsAfter(seq: number): Ball[] {
    return this.balls.filter((ball) => ball.seq > seq);
  }

  add(ball: Ball): void {
    this.balls.push(ball);
  }

  /**
   * Keep only this match and the one before it. Returns the first seq kept, so the same
   * balls can be deleted from the database, or null if there was nothing to drop.
   */
  forgetOldMatches(): number | null {
    const { last } = this;
    if (!last) return null;
    const keepFrom = last.loop - 1;
    if (this.balls[0]!.loop >= keepFrom) return null;
    this.balls = this.balls.filter((ball) => ball.loop >= keepFrom);
    return this.balls[0]!.seq;
  }
}
