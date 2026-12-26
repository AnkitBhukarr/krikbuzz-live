import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Ball } from '../shared/cricket.ts';
import { AiGuard } from './ai/guard.ts';
import { Ask } from './ask.ts';
import type { MatchAi } from './ai/types.ts';
import { createApp } from './app.ts';
import { readEmail } from './auth.ts';
import { BallStore } from './ballStore.ts';
import { Chat } from './chat.ts';
import { Commentary } from './commentary.ts';
import type { Db } from './db.ts';
import { Hub } from './hub.ts';
import { SCRIPT_COUNT, scriptFor } from './matchScript.ts';
import { hashPassword } from './passwords.ts';
import { Predictions, type LeaderRow } from './predictions.ts';
import { Simulator } from './simulator.ts';
import { Summaries } from './summaries.ts';
import { Tokens } from './tokens.ts';
import { UserStore } from './users.ts';

interface ServerOptions {
  db: Db;
  /**
   * Connections only the simulator uses, so a burst of logins, predictions or chat can never
   * make it wait for one and bowl a ball late. Defaults to `db`.
   */
  ballDb?: Db;
  port: number;
  ballIntervalMs: number;
  /** Signs sign-in tokens. Every server of the site must use the same one. */
  authSecret: string;
  /** The admin account, created or updated when the server starts. */
  admin?: { email: string; password: string; name?: string };
  /** How many proxies stand between visitors and us. */
  trustProxy?: number;
  /** The AI service, or null to run every feature on its fallback. */
  ai?: MatchAi | null;
  /** Write the commentary of every scripted ball ahead of time. The live site does. */
  commentaryAhead?: boolean;
}

/** Wire everything together. The tests start the same server the real site runs. */
export async function startServer({ db, ballDb = db, port, ballIntervalMs, authSecret, admin, trustProxy = 1, ai = null, commentaryAhead = false }: ServerOptions) {
  const store = new BallStore(ballDb);
  const users = new UserStore(db);
  if (admin) {
    const email = readEmail(admin.email);
    if (!email) throw new Error(`The admin email "${admin.email}" is not an email address`);
    await users.saveAdmin(email, admin.name ?? 'Admin', await hashPassword(admin.password));
  }

  const matches = new Map((await store.loadMatches()).map((match) => [match.id, match]));
  const demo = matches.get('demo')!;
  const predictions = new Predictions(db);
  // The top 10 of each match's leaderboard, ready for every page that joins.
  const leaders = new Map<string, LeaderRow[]>([[demo.id, (await predictions.leaderboard(demo.id)).slice(0, 10)]]);

  const guard = new AiGuard(ai);
  // Chat, commentary and the leaderboard go only to pages that asked for extras.
  const publishExtra = (matchId: string, message: object) => hub.publishExtra(matchId, message);
  const chat = new Chat(db, guard, publishExtra);
  await chat.load([...matches.keys()]);
  const commentary = new Commentary(db, guard, publishExtra);
  const summaries = new Summaries(db, guard, publishExtra);
  for (const match of matches.values()) {
    await commentary.load(match);
    await summaries.load(match);
  }

  // What a page that asked for extras gets when it joins, after any balls it missed.
  const hub: Hub = new Hub(matches, (matchId) => {
    const match = matches.get(matchId)!;
    return [
      { type: 'leaderboard', matchId, top: leaders.get(matchId) ?? [] },
      ...chat.recent(matchId).map((message) => ({ type: 'chat', ...message })),
      // A page that was away when a message was taken down still has it: these remove it.
      ...chat.removed(matchId).map((id) => ({ type: 'chat-removed', matchId, id })),
      { type: 'commentary', matchId, lines: commentary.linesFor(match) },
      ...summaries.for(match).map((summary) => ({ type: 'summary', ...summary })),
    ];
  });
  predictions.onLeaderboard = (matchId, top) => {
    leaders.set(matchId, top);
    hub.publishExtra(matchId, { type: 'leaderboard', matchId, top });
  };

  /** Work that follows a ball. It starts only after every fan has been sent the ball. */
  function afterBall(ball: Ball): void {
    const match = matches.get(ball.matchId);
    if (!match) return;
    predictions.scoreLater(match);
    commentary.add(ball);
    summaries.add(match, ball);
  }

  let lastBallAt = Date.now();
  const simulator = new Simulator({
    match: demo,
    store,
    intervalMs: ballIntervalMs,
    onBall: (ball) => {
      lastBallAt = Date.now();
      hub.publish(ball);
      setImmediate(() => afterBall(ball));
    },
  });
  const isHealthy = () => Date.now() - lastBallAt < 15_000;

  const app = createApp({
    matches,
    simulators: new Map([[demo.id, simulator]]),
    users,
    tokens: new Tokens(authSecret),
    predictions,
    chat,
    ask: new Ask(guard),
    summaries,
    isHealthy,
    trustProxy,
  });
  const server = createServer(
    {
      // Only WebSocket upgrades go to the hub. Some clients offer HTTP/2 on an ordinary request,
      // and that request still needs a normal answer.
      shouldUpgradeCallback: (request) => request.headers.upgrade?.toLowerCase() === 'websocket',
      // A host's proxy keeps idle connections open and reuses them, often for a minute or more.
      // Node's own default is 5 s, and a request sent just as Node closes a connection would fail.
      // This must be longer than the proxy's limit: check it when choosing the host.
      keepAliveTimeout: 120_000,
    },
    app,
  );
  hub.attach(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  simulator.start();
  if (commentaryAhead) {
    // Every scripted ball in the order they will be bowled, so the ones already bowled come last.
    const loop = demo.last?.loop ?? 0;
    const played = demo.current.length;
    const deliveries = Array.from({ length: SCRIPT_COUNT }, (_, index) => scriptFor(loop + index).deliveries).flat();
    commentary.writeAhead([...deliveries.slice(played), ...deliveries.slice(0, played)]);
  }
  // Overs that finished while the server was down are scored now.
  predictions.scoreLater(demo);

  return {
    port: (server.address() as AddressInfo).port,
    async stop() {
      await simulator.stop();
      // Fans are told to reconnect straight away (in a deploy, to the new server), before the
      // follow-up work below finishes what it started. What it saves is kept; what it would
      // still send to fans now goes nowhere.
      hub.close();
      await predictions.stop();
      await chat.stop();
      await commentary.stop();
      await summaries.stop();
      // Requests in progress may finish, but a slow one must not hold up a deploy.
      setTimeout(() => server.closeAllConnections(), 2_000).unref();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
