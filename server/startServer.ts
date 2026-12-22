import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.ts';
import { normaliseEmail } from './auth.ts';
import { BallStore } from './ballStore.ts';
import type { Db } from './db.ts';
import { Hub } from './hub.ts';
import { hashPassword } from './passwords.ts';
import { Simulator } from './simulator.ts';
import { Tokens } from './tokens.ts';
import { UserStore } from './users.ts';

interface ServerOptions {
  db: Db;
  port: number;
  ballIntervalMs: number;
  /** Signs sign-in tokens. Every server of the site must use the same one. */
  authSecret: string;
  /** The admin account, created or updated when the server starts. */
  admin?: { email: string; password: string; name?: string };
}

/** Wire everything together. The tests start the same server the real site runs. */
export async function startServer({ db, port, ballIntervalMs, authSecret, admin }: ServerOptions) {
  const store = new BallStore(db);
  const users = new UserStore(db);
  if (admin) {
    const email = normaliseEmail(admin.email);
    if (!email) throw new Error(`The admin email "${admin.email}" is not an email address`);
    await users.saveAdmin(email, admin.name ?? 'Admin', await hashPassword(admin.password));
  }

  const matches = new Map((await store.loadMatches()).map((match) => [match.id, match]));
  const demo = matches.get('demo')!;
  const hub = new Hub(matches);
  let lastBallAt = Date.now();
  const simulator = new Simulator({
    match: demo,
    store,
    intervalMs: ballIntervalMs,
    onBall: (ball) => {
      lastBallAt = Date.now();
      hub.publish(ball);
    },
  });
  const isHealthy = () => Date.now() - lastBallAt < 15_000;

  const app = createApp({
    matches,
    simulators: new Map([[demo.id, simulator]]),
    users,
    tokens: new Tokens(authSecret),
    isHealthy,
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

  return {
    port: (server.address() as AddressInfo).port,
    async stop() {
      await simulator.stop();
      hub.close();
      // Requests in progress may finish, but a slow one must not hold up a deploy.
      setTimeout(() => server.closeAllConnections(), 2_000).unref();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
