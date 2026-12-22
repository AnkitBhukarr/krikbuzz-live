import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.ts';
import { BallStore } from './ballStore.ts';
import type { Db } from './db.ts';
import { Hub } from './hub.ts';
import { Simulator } from './simulator.ts';

interface ServerOptions {
  db: Db;
  port: number;
  ballIntervalMs: number;
}

/** Wire everything together. The tests start the same server the real site runs. */
export async function startServer({ db, port, ballIntervalMs }: ServerOptions) {
  const store = new BallStore(db);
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
    createApp(matches, isHealthy),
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
