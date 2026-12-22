// Runs the page's own feed code in Node against the real server. It needs a few things
// that only a browser has, so those are stood in for here.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { LiveFeed, type FeedState } from '../web/src/liveFeed.ts';
import { assertNoGaps, launch, until, type Server } from './helpers.ts';

const { fetch: realFetch, WebSocket: RealSocket } = globalThis;

function openPage(t: TestContext, server: Server, { socketsBlocked = false } = {}) {
  const host = `localhost:${server.port}`;
  const sockets: WebSocket[] = [];
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { setInterval, setTimeout }),
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    location: { protocol: 'http:', host },
    fetch: (path: string, options?: RequestInit) => realFetch(`http://${host}${path}`, options),
    WebSocket: class extends RealSocket {
      constructor(url: string) {
        super(socketsBlocked ? url.replace('/ws?', '/blocked?') : url);
        sockets.push(this);
      }
    },
  });
  t.after(() => Object.assign(globalThis, { fetch: realFetch, WebSocket: RealSocket }));

  const page = { state: null as FeedState | null, sockets };
  const feed = new LiveFeed('demo', (state) => (page.state = state));
  feed.start();
  t.after(() => feed.stop());
  return page;
}

test('after a dropped connection the page asks for what it missed, and has every ball', async (t) => {
  const page = openPage(t, await launch(t, 20));
  await until(() => page.state !== null && page.state.balls.length >= 10, 'ten balls');
  page.sockets[0]!.close();
  const last = page.state!.balls.at(-1)!.seq;

  await until(() => page.sockets.length === 2, 'the page to reconnect');
  assert.equal(new URL(page.sockets[1]!.url).searchParams.get('since'), String(last));
  await until(() => page.state!.balls.length >= 60, 'sixty balls');
  assertNoGaps(page.state!.balls, 1);
  assert.equal(page.state!.connection, 'live');
});

test('the score keeps moving on a network that blocks WebSockets', async (t) => {
  t.mock.method(Math, 'random', () => 0); // the shortest waits between tries
  const page = openPage(t, await launch(t, 50), { socketsBlocked: true });
  await until(() => page.state !== null && page.state.balls.length >= 1, 'the first load');
  const before = page.state!.balls.length;
  await until(() => page.state!.balls.length > before, 'a newer score');
  assertNoGaps(page.state!.balls, 1);
  assert.equal(page.state!.connection, 'reconnecting');
});
