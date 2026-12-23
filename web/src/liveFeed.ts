import { matchResult, type Ball } from '../../shared/cricket.ts';

export type Connection = 'connecting' | 'live' | 'reconnecting';

export interface FeedState {
  phase: 'loading' | 'ready' | 'error';
  connection: Connection;
  /** Every ball of the match being played now, oldest first. */
  balls: Ball[];
  previousResult: string | null;
  /** Set when the server can't be reached and the balls are the copy this page saved, at that time. */
  savedAt: number | null;
}

export const STARTING: FeedState = { phase: 'loading', connection: 'connecting', balls: [], previousResult: null, savedAt: null };

/** A ball is due every 2.5 seconds, so silence this long means the connection is dead. */
const SILENCE_LIMIT_MS = 8_000;
const MAX_RETRY_MS = 10_000;
/** How often the page saves its copy of the match, for when there is no connection. */
const SAVE_EVERY_MS = 10_000;

/** The match as this page last saw it. */
export interface SavedMatch {
  balls: Ball[];
  previousResult: string | null;
  savedAt: number;
}

/**
 * Follows one match. It loads the balls so far, then listens for new ones. After a
 * dropped connection it asks for everything after the last ball it has.
 */
export interface FeedOptions {
  /** Also receive chat, commentary, the leaderboard and summaries. */
  extras?: boolean;
  onExtra?: (message: { type: string }) => void;
  /** Where to keep a copy of the match, to show when the server can't be reached. */
  store?: { read(matchId: string): SavedMatch | null; write(matchId: string, match: SavedMatch): void };
}

export class LiveFeed {
  readonly #matchId: string;
  readonly #onChange: (state: FeedState) => void;
  readonly #options: FeedOptions;
  #state = STARTING;
  #socket: WebSocket | null = null;
  #attempts = 0;
  #failures = 0;
  #lastHeardAt = 0;
  #lastSavedAt = 0;
  #retryTimer: number | undefined;
  #watchdog: number | undefined;
  #stopped = false;

  constructor(matchId: string, onChange: (state: FeedState) => void, options: FeedOptions = {}) {
    this.#matchId = matchId;
    this.#onChange = onChange;
    this.#options = options;
  }

  start(): void {
    this.#watchdog = window.setInterval(this.#checkSilence, 2_000);
    window.addEventListener('online', this.#wake);
    document.addEventListener('visibilitychange', this.#wake);
    void this.#load();
  }

  stop(): void {
    this.#stopped = true;
    clearInterval(this.#watchdog);
    window.removeEventListener('online', this.#wake);
    document.removeEventListener('visibilitychange', this.#wake);
    this.#newAttempt();
  }

  /** Try again now, for the button on the error screen. */
  retry(): void {
    this.#failures = 0;
    this.#update({ phase: 'loading' });
    void this.#load();
  }

  /** Start from scratch: fetch the match as it stands, then listen for new balls. */
  async #load(): Promise<void> {
    const isLatest = this.#newAttempt();
    if (this.#state.phase === 'ready') this.#update({ connection: 'reconnecting' });
    try {
      const response = await fetch(`/api/matches/${this.#matchId}`, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`The server answered ${response.status}`);
      const { match } = (await response.json()) as { match: Pick<FeedState, 'balls' | 'previousResult'> };
      if (!isLatest()) return;
      this.#update({ phase: 'ready', balls: match.balls, previousResult: match.previousResult, savedAt: null });
      this.#save();
      this.#openSocket();
    } catch {
      if (!isLatest()) return;
      if (this.#state.phase !== 'ready') {
        // No server: show the match as this page last saw it, if it kept a copy.
        const saved = this.#options.store?.read(this.#matchId);
        this.#update(saved ? { phase: 'ready', ...saved } : { phase: 'error' });
      }
      this.#retryLater();
    }
  }

  /** Listen for new balls. The server first sends any we missed after `since`. */
  #openSocket(): void {
    const isLatest = this.#newAttempt();
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const since = this.#state.balls.at(-1)?.seq ?? 0;
    const extras = this.#options.extras ? '&extras=1' : '';
    const socket = new WebSocket(`${scheme}://${location.host}/ws?matchId=${this.#matchId}&since=${since}${extras}`);
    this.#socket = socket;
    this.#lastHeardAt = Date.now();

    socket.onmessage = (event) => {
      const message = JSON.parse(event.data as string) as { type: string };
      if (message.type === 'ball') this.#addBall(message as Ball);
      else if (!this.#stopped) this.#options.onExtra?.(message);
    };
    socket.onclose = () => {
      if (!isLatest()) return;
      this.#socket = null;
      this.#retryLater();
    };
  }

  /**
   * Every attempt cancels the one before it, so a slow answer can't replace a newer one
   * and there is never more than one socket. Returns a check for "is this still the latest?"
   */
  #newAttempt(): () => boolean {
    this.#attempts += 1;
    const attempt = this.#attempts;
    clearTimeout(this.#retryTimer);
    this.#socket?.close();
    this.#socket = null;
    return () => attempt === this.#attempts;
  }

  #addBall(ball: Ball): void {
    const { balls } = this.#state;
    const previous = balls.at(-1);
    if (previous && ball.seq <= previous.seq) return; // we have it already
    if (previous && ball.seq > previous.seq + 1) {
      // We were away longer than the server keeps balls, so a replay can't fill the gap.
      void this.#load();
      return;
    }
    this.#lastHeardAt = Date.now();
    this.#failures = 0;
    // "Live" only once a ball has come through. An open connection alone doesn't prove the match is moving.
    if (previous && previous.loop !== ball.loop) {
      this.#update({ connection: 'live', balls: [ball], previousResult: matchResult(previous) });
    } else {
      this.#update({ connection: 'live', balls: [...balls, ball] });
    }
    this.#save();
  }

  /** Keep a copy of the match for when the server can't be reached, at most every 10 seconds. */
  #save(): void {
    const now = Date.now();
    if (!this.#options.store || now - this.#lastSavedAt < SAVE_EVERY_MS) return;
    this.#lastSavedAt = now;
    const { balls, previousResult } = this.#state;
    this.#options.store.write(this.#matchId, { balls, previousResult, savedAt: now });
  }

  #retryLater(): void {
    this.#update({ connection: 'reconnecting' });
    // Wait longer after each failure. The random part stops every fan coming back at the same instant.
    const wait = Math.min(MAX_RETRY_MS, 500 * 2 ** this.#failures) * (0.5 + Math.random() / 2);
    this.#failures += 1;
    this.#retryTimer = window.setTimeout(() => this.#reconnect(), wait);
  }

  #reconnect(): void {
    // Some networks block WebSockets. Loading the match again at least keeps the score moving.
    // A saved copy is always replaced by a fresh load: it may be from long ago.
    if (this.#state.phase === 'ready' && this.#state.savedAt === null && this.#failures <= 3) this.#openSocket();
    else void this.#load();
  }

  /** The signal is back, or the fan is looking at the page again. Don't sit out a long wait. */
  #wake = (): void => {
    if (document.visibilityState === 'hidden') return;
    if (this.#socket) {
      this.#checkSilence();
    } else {
      this.#failures = 0;
      this.#reconnect();
    }
  };

  /** Phones often leave a socket looking open after the signal has gone. */
  #checkSilence = (): void => {
    if (document.visibilityState === 'hidden' || !this.#socket) return;
    if (Date.now() - this.#lastHeardAt > SILENCE_LIMIT_MS) void this.#load();
  };

  #update(change: Partial<FeedState>): void {
    if (this.#stopped) return;
    this.#state = { ...this.#state, ...change };
    this.#onChange(this.#state);
  }
}
