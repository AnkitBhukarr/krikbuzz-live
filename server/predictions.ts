import { Router } from 'express';
import { inningsFinished, matchResult } from '../shared/cricket.ts';
import { BUCKETS, nextOver, overState, pointsFor, type Bucket, type OverRef } from '../shared/predictions.ts';
import { optionalUser, refuse, requireUser } from './auth.ts';
import type { Db } from './db.ts';
import type { LiveMatch } from './liveMatch.ts';
import type { TokenUser, Tokens } from './tokens.ts';

/** A prediction as the API shows it. */
export interface Prediction {
  id: number;
  matchId: string;
  loop: number;
  innings: 1 | 2;
  over: number;
  bucket: Bucket;
  status: 'pending' | 'scored' | 'void';
  overRuns: number | null;
  points: number | null;
  createdAt: string;
}

export interface LeaderRow {
  rank: number;
  userId: number;
  name: string;
  points: number;
  predictions: number;
  /** Right bucket, 10 points each. */
  exact: number;
  /** Next bucket, 3 points each. */
  close: number;
}

const COLUMNS = `id, match_id AS "matchId", match_loop AS loop, innings, over_no AS over, bucket, status,
  over_runs AS "overRuns", points, created_at AS "createdAt"`;

/** How stale the leaderboard may be when nothing here has changed it, for when another server did. */
const LEADERBOARD_MAX_AGE_MS = 5_000;

/** Fans' predictions: taking them, scoring them and adding them up. */
export class Predictions {
  readonly #db: Db;
  readonly #boards = new Map<string, { rows: LeaderRow[]; builtAt: number }>();
  readonly #building = new Map<string, Promise<LeaderRow[]>>();
  readonly #scoring = new Map<string, { again: boolean; done: Promise<void> }>();
  #stopped = false;
  /** Called with the new top 10 after an over is scored. */
  onLeaderboard: (matchId: string, top: LeaderRow[]) => void = () => {};

  constructor(db: Db) {
    this.#db = db;
  }

  /**
   * Take a prediction, or say why not. `last` is the newest ball, read at the moment the
   * request arrives: an over locks the instant its first ball is sent to fans.
   */
  async make(match: LiveMatch, user: TokenUser, body: Record<string, unknown>): Promise<{ status: number; body: object }> {
    const innings = toInt(body.innings);
    const over = toInt(body.over);
    const bucket = toBucket(body.bucket);
    const askedLoop = body.loop === undefined || body.loop === null ? null : toInt(body.loop);
    if (innings !== 1 && innings !== 2) return error(400, 'innings must be 1 or 2');
    if (over === null || over < 0 || over > 19) return error(400, 'over must be a whole number from 0 to 19, counting from 0 like the balls do');
    if (!bucket) return error(400, `bucket must be one of ${BUCKETS.join(', ')}`);
    if (body.loop !== undefined && body.loop !== null && (askedLoop === null || askedLoop < 0)) {
      return error(400, 'loop must be a whole number');
    }

    const { last } = match;
    const current = last?.loop ?? 0;
    const decided = last !== undefined && matchResult(last) !== null;
    // Without a loop, the prediction is for the match being played, or for the next one once
    // this one has been decided.
    const loop = askedLoop ?? (decided ? current + 1 : current);
    const next = nextOver(last);
    const closed = error(409, 'Predictions for that over closed when it started.', { next });
    if (loop < current || (loop === current && decided)) return closed;
    if (loop > current + 1) return error(400, 'You can predict the match being played or the next one', { next });
    if (loop === current && last) {
      const started = innings < last.innings || (innings === last.innings && over <= last.over);
      const inningsOver = innings === 1 && last.innings === 1 && inningsFinished(last);
      if (started || inningsOver) return closed;
    }

    // The UNIQUE key decides "one per over", so two requests at once can't both get in.
    const [saved] = await this.#db.query<Prediction>(
      `INSERT INTO predictions (match_id, match_loop, innings, over_no, user_id, bucket)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (match_id, match_loop, innings, over_no, user_id) DO NOTHING
       RETURNING ${COLUMNS}`,
      [match.id, loop, innings, over, user.id, bucket],
    );
    if (!saved) {
      const [existing] = await this.#db.query<Prediction>(
        `SELECT ${COLUMNS} FROM predictions
         WHERE match_id = $1 AND match_loop = $2 AND innings = $3 AND over_no = $4 AND user_id = $5`,
        [match.id, loop, innings, over, user.id],
      );
      return error(409, 'You have already predicted that over.', { prediction: existing });
    }
    this.#markStale(match.id); // so the new fan is on the leaderboard straight away
    return { status: 201, body: { prediction: saved } };
  }

  /** A fan's newest 50 predictions for a match. */
  mine(matchId: string, userId: number): Promise<Prediction[]> {
    return this.#db.query<Prediction>(
      `SELECT ${COLUMNS} FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 50`,
      [matchId, userId],
    );
  }

  /** A fan's points from every prediction for a match, as the leaderboard counts them. */
  async pointsOf(matchId: string, userId: number): Promise<number> {
    const [row] = await this.#db.query<{ points: number }>(
      'SELECT COALESCE(SUM(points), 0)::int AS points FROM predictions WHERE match_id = $1 AND user_id = $2',
      [matchId, userId],
    );
    return row?.points ?? 0;
  }

  /** Everyone who has predicted on this match, best first. */
  async leaderboard(matchId: string): Promise<LeaderRow[]> {
    const board = this.#boards.get(matchId);
    if (board && Date.now() - board.builtAt < LEADERBOARD_MAX_AGE_MS) return board.rows;
    // However many fans ask at once, the database is asked once.
    const building = this.#building.get(matchId);
    if (building) return building;
    const build: Promise<LeaderRow[]> = this.#buildLeaderboard(matchId)
      .then((rows) => {
        // Kept only if it is still the newest build. If a prediction or a score came in while
        // the database was answering, these rows may not have it, so the next fan asks again.
        if (this.#building.get(matchId) === build) this.#boards.set(matchId, { rows, builtAt: Date.now() });
        return rows;
      })
      .finally(() => {
        if (this.#building.get(matchId) === build) this.#building.delete(matchId);
      });
    this.#building.set(matchId, build);
    return build;
  }

  /**
   * Score every over that has finished since the last time. It runs after every ball and once
   * when the server starts, so a restart can't make it miss an over. Runs that overlap are
   * merged: if balls come faster than the database answers, the next run picks them all up.
   */
  scoreLater(match: LiveMatch): void {
    if (this.#stopped) return;
    const running = this.#scoring.get(match.id);
    if (running) {
      running.again = true;
      return;
    }
    const state = { again: true, done: Promise.resolve() };
    state.done = (async () => {
      while (state.again && !this.#stopped) {
        state.again = false;
        try {
          if (await this.scorePending(match)) {
            this.onLeaderboard(match.id, (await this.leaderboard(match.id)).slice(0, 10));
          }
        } catch (error) {
          console.error('Could not score predictions. The next ball tries again:', error);
        }
      }
      this.#scoring.delete(match.id);
    })();
    this.#scoring.set(match.id, state);
  }

  /** Finish any scoring in progress and start no more, before the database is closed. */
  async stop(): Promise<void> {
    this.#stopped = true;
    await Promise.all([...this.#scoring.values()].map((state) => state.done));
  }

  /** Returns true if any prediction got points. */
  async scorePending(match: LiveMatch): Promise<boolean> {
    const overs = await this.#db.query<OverRef>(
      `SELECT DISTINCT match_loop AS loop, innings, over_no AS over FROM predictions
       WHERE match_id = $1 AND status = 'pending' ORDER BY 1, 2, 3`,
      [match.id],
    );
    let scored = false;
    for (const over of overs) {
      const state = overState(match.balls, over);
      const where = [match.id, over.loop, over.innings, over.over];
      if (state.kind === 'void') {
        await this.#db.query(
          `UPDATE predictions SET status = 'void', scored_at = now()
           WHERE match_id = $1 AND match_loop = $2 AND innings = $3 AND over_no = $4 AND status = 'pending'`,
          where,
        );
      } else if (state.kind === 'complete') {
        // "AND status = 'pending'" makes this happen once per row. If two servers run it at the
        // same moment, Postgres makes the second wait, check again, and find nothing to do.
        const rows = await this.#db.query(
          `UPDATE predictions SET status = 'scored', over_runs = $5, scored_at = now(),
             points = CASE bucket WHEN '0-5' THEN $6::int WHEN '6-10' THEN $7::int ELSE $8::int END
           WHERE match_id = $1 AND match_loop = $2 AND innings = $3 AND over_no = $4 AND status = 'pending'
           RETURNING id`,
          [...where, state.runs, ...BUCKETS.map((bucket) => pointsFor(bucket, state.runs))],
        );
        if (rows.length > 0) scored = true;
      }
    }
    if (scored) this.#markStale(match.id);
    return scored;
  }

  /**
   * Called after a prediction or a score is saved. The saved leaderboard, and any being built
   * from the data as it was before, must not be used again: the next fan gets a fresh one.
   */
  #markStale(matchId: string): void {
    this.#boards.delete(matchId);
    this.#building.delete(matchId);
  }

  #buildLeaderboard(matchId: string): Promise<LeaderRow[]> {
    // Points live on each prediction and are added up here, so there is no running total that
    // could be increased twice. RANK() gives equal points equal places: 1, 2, 2, 4.
    return this.#db.query<LeaderRow>(
      `SELECT (RANK() OVER (ORDER BY COALESCE(SUM(p.points), 0) DESC))::int AS rank,
              u.id AS "userId", u.name,
              COALESCE(SUM(p.points), 0)::int AS points,
              COUNT(*)::int AS predictions,
              (COUNT(*) FILTER (WHERE p.points = 10))::int AS exact,
              (COUNT(*) FILTER (WHERE p.points = 3))::int AS close
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY u.id, u.name
       ORDER BY points DESC, exact DESC, u.id`,
      [matchId],
    );
  }
}

/** POST and GET /:id/predictions and GET /:id/leaderboard, mounted at /api/matches. */
export function predictionRoutes(matches: Map<string, LiveMatch>, predictions: Predictions, tokens: Tokens): Router {
  const router = Router();

  router.post('/:id/predictions', requireUser(tokens), async (req, res) => {
    const match = matches.get(req.params.id as string);
    if (!match) return refuse(res, 404, 'Match not found');
    const answer = await predictions.make(match, res.locals.user as TokenUser, bodyOf(req.body));
    res.status(answer.status).json(answer.body);
  });

  router.get('/:id/predictions', optionalUser(tokens), async (req, res) => {
    const match = matches.get(req.params.id as string);
    if (!match) return refuse(res, 404, 'Match not found');
    const user = res.locals.user as TokenUser | undefined;
    res.json({
      matchId: match.id,
      buckets: BUCKETS,
      next: nextOver(match.last),
      predictions: user ? await predictions.mine(match.id, user.id) : [],
      points: user ? await predictions.pointsOf(match.id, user.id) : 0,
    });
  });

  router.get('/:id/leaderboard', optionalUser(tokens), async (req, res) => {
    const match = matches.get(req.params.id as string);
    if (!match) return refuse(res, 404, 'Match not found');
    const asked = toInt(req.query.limit);
    // Long by default, so a test can find the fan it just made.
    const limit = asked === null ? 500 : Math.min(Math.max(asked, 1), 1000);
    const rows = await predictions.leaderboard(match.id);
    const user = res.locals.user as TokenUser | undefined;
    res.json({
      matchId: match.id,
      period: 'all',
      leaderboard: rows.slice(0, limit),
      me: (user && rows.find((row) => row.userId === user.id)) ?? null,
    });
  });

  return router;
}

function error(status: number, message: string, extra: object = {}) {
  return { status, body: { error: message, ...extra } };
}

/** A request body that isn't an object, such as `[1]` or `"x"`, counts as empty. */
export function bodyOf(body: unknown): Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** A whole number, given as a number or as digits in a string. Anything else is null. */
export function toInt(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null;
  if (typeof value === 'string' && /^\s*-?\d{1,9}\s*$/.test(value)) return Number(value);
  return null;
}

/** "6-10", " 6 - 10 " and "6–10" (with an en dash) all mean the same bucket. */
function toBucket(value: unknown): Bucket | null {
  if (typeof value !== 'string') return null;
  const tidy = value.replace(/\s+/g, '').replace(/[\u2012-\u2015]/g, '-');
  return (BUCKETS as readonly string[]).includes(tidy) ? (tidy as Bucket) : null;
}
