import type { Ball } from '../shared/cricket.ts';
import type { Db } from './db.ts';
import { LiveMatch } from './liveMatch.ts';

/** Every database query about matches and balls. */
export class BallStore {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** Every match with its stored balls, for when the server starts. */
  async loadMatches(): Promise<LiveMatch[]> {
    const rows = await this.#db.query<{ id: string; name: string }>('SELECT id, name FROM matches ORDER BY created_at, id');
    return Promise.all(rows.map(async ({ id, name }) => new LiveMatch(id, name, await this.ballsAfter(id, 0))));
  }

  /** Save a ball. Returns false if this seq is already taken. */
  async insert(ball: Ball): Promise<boolean> {
    const rows = await this.#db.query(
      `INSERT INTO balls (match_id, seq, data) VALUES ($1, $2, $3)
       ON CONFLICT (match_id, seq) DO NOTHING RETURNING seq`,
      [ball.matchId, ball.seq, JSON.stringify(ball)],
    );
    return rows.length === 1;
  }

  async ballsAfter(matchId: string, seq: number): Promise<Ball[]> {
    const rows = await this.#db.query<{ data: Ball }>(
      'SELECT data FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq',
      [matchId, seq],
    );
    return rows.map((row) => row.data);
  }

  async deleteBefore(matchId: string, seq: number): Promise<void> {
    await this.#db.query('DELETE FROM balls WHERE match_id = $1 AND seq < $2', [matchId, seq]);
  }
}
