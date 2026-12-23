import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { Ball } from '../shared/cricket.ts';
import type { LiveMatch } from './liveMatch.ts';
import { parseSince } from './parseSince.ts';

const PING_EVERY_MS = 30_000;
/**
 * A fan this far behind is on a dead or hopeless connection. The longest replay is about
 * 200 KB, so this has to stay well above that.
 */
const MAX_BUFFERED_BYTES = 1_000_000;
const GOODBYE_MS = 2_000;

interface Fan {
  socket: WebSocket;
  /** The last ball they had when they joined. */
  since: number;
  answeredPing: boolean;
  /** Wants chat, commentary and the leaderboard too, not only balls. */
  extras: boolean;
}

/**
 * Everything a page that asks for extras needs on joining: recent chat, commentary, the
 * leaderboard. It must be ready in memory, because nothing may wait between replaying the
 * balls and joining the room.
 */
export type Snapshot = (matchId: string) => object[];

/** Keeps track of who is watching each match and sends them every ball. */
export class Hub {
  readonly #matches: Map<string, LiveMatch>;
  readonly #fans = new Map<string, Set<Fan>>();
  readonly #sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  readonly #pinger: NodeJS.Timeout;

  readonly #snapshot: Snapshot;

  constructor(matches: Map<string, LiveMatch>, snapshot: Snapshot = () => []) {
    this.#matches = matches;
    this.#snapshot = snapshot;
    for (const id of matches.keys()) this.#fans.set(id, new Set());
    this.#pinger = setInterval(() => this.#dropDeadConnections(), PING_EVERY_MS);
  }

  /**
   * Accept WebSocket connections on /ws?matchId=<id>&since=<seq>. A connection with only those
   * two gets ball messages and nothing else, exactly as the brief describes. The page adds
   * &extras=1 to get chat, commentary and the leaderboard as well.
   */
  attach(server: Server): void {
    server.on('upgrade', (request, socket, head) => {
      socket.on('error', () => socket.destroy());

      const url = URL.parse(request.url ?? '', 'http://localhost');
      const match = url?.pathname === '/ws' ? this.#matches.get(url.searchParams.get('matchId') ?? '') : undefined;
      const since = parseSince(url?.searchParams.get('since'));
      const extras = ['1', 'true'].includes(url?.searchParams.get('extras') ?? '');
      if (!match || since === undefined) {
        const status = match ? '400 Bad Request' : '404 Not Found';
        socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
        return;
      }

      this.#sockets.handleUpgrade(request, socket, head, (ws) => {
        socket.cork(); // send the whole replay in one write, not one write per ball
        this.#join(ws, match, since, extras);
        socket.uncork();
      });
    });
  }

  /**
   * Send the balls a fan missed, then add them to the live list. Node runs one thing at a
   * time, and nothing here waits, so no ball can be bowled between the two steps. That is
   * why nobody gets a gap or a repeat.
   */
  #join(socket: WebSocket, match: LiveMatch, since: number | null, extras: boolean): void {
    const fan: Fan = { socket, since: since ?? 0, answeredPing: true, extras };
    if (since !== null) {
      for (const ball of match.ballsAfter(since)) this.#send(fan, JSON.stringify(ball));
    }
    if (extras) {
      for (const message of this.#snapshot(match.id)) this.#send(fan, JSON.stringify(message));
    }
    const room = this.#fans.get(match.id)!;
    room.add(fan);

    socket.on('close', () => room.delete(fan));
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => (fan.answeredPing = true));
  }

  publish(ball: Ball): void {
    const message = JSON.stringify(ball); // once, however many fans there are
    for (const fan of this.#fans.get(ball.matchId) ?? []) {
      // During a deploy, a fan can come from the other server with a ball we don't have yet.
      if (ball.seq > fan.since) this.#send(fan, message);
    }
  }

  /** Send chat, commentary or the leaderboard to the fans who asked for extras. */
  publishExtra(matchId: string, message: object): void {
    const text = JSON.stringify(message);
    for (const fan of this.#fans.get(matchId) ?? []) {
      if (fan.extras) this.#send(fan, text);
    }
  }

  #send({ socket }: Fan, message: string): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    // Better to cut a stuck fan off than let memory grow. They reconnect and get a replay.
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) socket.terminate();
    else socket.send(message);
  }

  #dropDeadConnections(): void {
    for (const room of this.#fans.values()) {
      for (const fan of room) {
        if (!fan.answeredPing) {
          fan.socket.terminate();
          continue;
        }
        fan.answeredPing = false;
        fan.socket.ping();
      }
    }
  }

  close(): void {
    clearInterval(this.#pinger);
    this.#sockets.close(); // from now on, anyone still joining is turned away with a 503
    const fans = [...this.#fans.values()].flatMap((room) => [...room]);
    for (const fan of fans) fan.socket.close(1001, 'Server restarting');
    // A phone that has lost signal never answers the goodbye, and must not hold up a deploy.
    setTimeout(() => fans.forEach((fan) => fan.socket.terminate()), GOODBYE_MS).unref();
  }
}
