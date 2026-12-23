// The page's feed code on its own, with a pretend server and a pretend clock, so each rule
// can be checked in a few milliseconds without waiting for real balls.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { scriptFor } from '../server/matchScript.ts';
import { matchResult, type Ball } from '../shared/cricket.ts';
import { LiveFeed, type FeedOptions, type FeedState, type SavedMatch } from '../web/src/liveFeed.ts';

/** The ball with this seq, when every match is played in turn from seq 1. */
function ballAt(seq: number): Ball {
  let position = seq - 1;
  let loop = 0;
  while (position >= scriptFor(loop).deliveries.length) position -= scriptFor(loop++).deliveries.length;
  return { type: 'ball', matchId: 'demo', seq, loop, at: '2026-12-01T00:00:00.000Z', ...scriptFor(loop).deliveries[position]! };
}
const range = (first: number, last: number) => Array.from({ length: last - first + 1 }, (_, i) => ballAt(first + i));

/** Let the feed's awaits finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

class PretendSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    queueMicrotask(() => !this.closed && this.onopen?.()); // as in a browser, it opens a moment later
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => this.onclose?.()); // as in a browser, the close event comes later
  }
  send(ball: Ball) {
    this.onmessage?.({ data: JSON.stringify(ball) });
  }
}

function openPage(t: TestContext, balls: Ball[], mode: 'up' | 'down' | 'hold' = 'up', options: FeedOptions = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-12-01T00:00:00Z') });
  const page = {
    state: null as unknown as FeedState,
    sockets: [] as PretendSocket[],
    fetches: 0,
    /** What GET /api/matches/demo answers. 'down' fails, 'hold' waits until `release` is called. */
    server: { balls, previousResult: null as string | null, mode },
    release: [] as (() => void)[],
    get socket() {
      return this.sockets.at(-1)!;
    },
    seqs: () => page.state.balls.map((ball) => ball.seq),
  };

  const names = ['window', 'document', 'location', 'fetch', 'WebSocket'];
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  Object.assign(globalThis, {
    window: Object.assign(new EventTarget(), { setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a), setInterval: (...a: Parameters<typeof setInterval>) => setInterval(...a) }),
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    location: { protocol: 'https:', host: 'example.test' },
    fetch: async () => {
      page.fetches += 1;
      const answer = { match: { balls: page.server.balls, previousResult: page.server.previousResult } };
      if (page.server.mode === 'down') throw new TypeError('Failed to fetch');
      if (page.server.mode === 'hold') await new Promise<void>((resolve) => page.release.push(resolve));
      return { ok: true, status: 200, json: async () => structuredClone(answer) };
    },
    WebSocket: class extends PretendSocket {
      constructor(url: string) {
        super(url);
        page.sockets.push(this);
      }
    },
  });

  const feed = new LiveFeed('demo', (state) => (page.state = state), options);
  feed.start();
  t.after(() => {
    feed.stop();
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  });
  return { page, feed };
}

test('says "Live" only once a ball arrives', async (t) => {
  const { page } = openPage(t, range(1, 3));
  await settle();
  assert.equal(page.state.phase, 'ready');
  assert.equal(page.state.connection, 'connecting'); // the socket may be open, but nothing has come through
  page.socket.send(ballAt(4));
  assert.equal(page.state.connection, 'live');
});

test('a repeated ball is shown once, and after a gap the match is loaded again', async (t) => {
  const { page } = openPage(t, range(1, 3));
  await settle();
  assert.equal(page.socket.url, 'wss://example.test/ws?matchId=demo&since=3');
  page.socket.send(ballAt(3));
  page.socket.send(ballAt(4));
  assert.deepEqual(page.seqs(), [1, 2, 3, 4]);

  page.server.balls = range(1, 6);
  page.socket.send(ballAt(6)); // 5 never came
  assert.deepEqual(page.seqs(), [1, 2, 3, 4]);
  assert.equal(page.fetches, 2);
  await settle();
  assert.deepEqual(page.seqs(), [1, 2, 3, 4, 5, 6]);
});

test('the next match starts a new scoreboard, and the last one is remembered', async (t) => {
  const first = scriptFor(0).deliveries.length;
  const { page } = openPage(t, range(1, first));
  await settle();
  page.socket.send(ballAt(first + 1));
  assert.deepEqual(page.seqs(), [first + 1]);
  assert.equal(page.state.previousResult, matchResult(ballAt(first)));
  assert.notEqual(page.state.previousResult, null);
});

test('eight seconds of silence on an open socket counts as a lost connection', async (t) => {
  const { page } = openPage(t, range(1, 3));
  await settle();
  t.mock.timers.tick(6_000);
  page.socket.send(ballAt(4)); // a ball resets the clock
  t.mock.timers.tick(6_000);
  assert.equal(page.fetches, 1);
  t.mock.timers.tick(4_000);
  assert.equal(page.fetches, 2);
  assert.equal(page.state.connection, 'reconnecting'); // not "Live" over an old score
  await settle();
  page.socket.send(ballAt(4));
  assert.equal(page.state.connection, 'live');
});

test('when the signal comes back or the tab is shown again, it reconnects at once', async (t) => {
  const { page } = openPage(t, range(1, 3));
  await settle();
  page.socket.close(); // the connection drops
  await settle();
  assert.equal(page.sockets.length, 1);
  window.dispatchEvent(new Event('online'));
  assert.equal(page.sockets.length, 2);

  page.socket.close();
  await settle();
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(page.sockets.length, 3);
});

test('waits longer after each failed try, and starts again from short once a ball arrives', async (t) => {
  t.mock.method(Math, 'random', () => 1); // the longest wait each time
  const { page } = openPage(t, range(1, 3));
  await settle();
  const dropAndCountWait = async () => {
    const count = page.sockets.length;
    page.socket.close();
    await settle();
    let waited = 0;
    while (page.sockets.length === count && waited < 20_000) {
      t.mock.timers.tick(100);
      waited += 100;
    }
    return waited;
  };
  assert.deepEqual([await dropAndCountWait(), await dropAndCountWait(), await dropAndCountWait()], [500, 1_000, 2_000]);
  page.socket.send(ballAt(4));
  assert.equal(await dropAndCountWait(), 500);
});

test('a failed first load shows the error, and the page recovers by itself', async (t) => {
  t.mock.method(Math, 'random', () => 1);
  const { page } = openPage(t, range(1, 3), 'down');
  await settle();
  assert.equal(page.state.phase, 'error');
  assert.equal(page.sockets.length, 0);

  page.server.mode = 'up';
  t.mock.timers.tick(500);
  await settle();
  assert.equal(page.state.phase, 'ready');
  assert.deepEqual(page.seqs(), [1, 2, 3]);
  assert.equal(page.socket.url, 'wss://example.test/ws?matchId=demo&since=3');
});

test('a slow answer to an older request is never shown', async (t) => {
  const { page, feed } = openPage(t, range(1, 2), 'hold'); // the first load hangs
  await settle();
  page.server.mode = 'up';
  page.server.balls = range(1, 5);
  feed.retry();
  await settle();
  assert.deepEqual(page.seqs(), [1, 2, 3, 4, 5]);
  const socket = page.socket;
  page.release.forEach((resolve) => resolve()); // the old answer finally arrives
  await settle();
  assert.deepEqual(page.seqs(), [1, 2, 3, 4, 5]);
  assert.equal(page.socket, socket);
});

/** A pretend localStorage for the page's copy of the match. */
function pretendStore(kept?: SavedMatch) {
  const copies = new Map<string, SavedMatch>(kept ? [['demo', kept]] : []);
  return {
    copies,
    read: (matchId: string) => structuredClone(copies.get(matchId) ?? null),
    write: (matchId: string, match: SavedMatch) => void copies.set(matchId, structuredClone(match)),
  };
}

test('keeps a copy of the match as it goes, at most every 10 seconds', async (t) => {
  const store = pretendStore();
  const { page } = openPage(t, range(1, 3), 'up', { store });
  await settle();
  const keptSeqs = () => store.copies.get('demo')!.balls.map((ball) => ball.seq);
  assert.deepEqual(keptSeqs(), [1, 2, 3], 'saved as soon as it loads');

  page.socket.send(ballAt(4));
  assert.deepEqual(keptSeqs(), [1, 2, 3], 'not again so soon');
  t.mock.timers.tick(10_000);
  page.socket.send(ballAt(5));
  assert.deepEqual(keptSeqs(), [1, 2, 3, 4, 5]);
  assert.equal(store.copies.get('demo')!.savedAt, Date.now());
});

test('with no server, the page shows the copy it kept, until a fresh load replaces it', async (t) => {
  t.mock.method(Math, 'random', () => 1);
  const savedAt = Date.parse('2026-11-30T18:00:00Z');
  const store = pretendStore({ balls: range(1, 3), previousResult: null, savedAt });
  const { page } = openPage(t, range(1, 6), 'down', { store });
  await settle();
  assert.equal(page.state.phase, 'ready', 'the scorecard, not the error');
  assert.deepEqual(page.seqs(), [1, 2, 3]);
  assert.equal(page.state.savedAt, savedAt);

  // The server is back. A copy may be from long ago, so the match is loaded afresh, not patched.
  page.server.mode = 'up';
  t.mock.timers.tick(500);
  await settle();
  assert.deepEqual(page.seqs(), [1, 2, 3, 4, 5, 6]);
  assert.equal(page.state.savedAt, null);
  assert.equal(page.socket.url, 'wss://example.test/ws?matchId=demo&since=6');
});
