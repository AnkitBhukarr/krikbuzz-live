import { Router } from 'express';
import type { AiGuard } from './ai/guard.ts';
import type { Moderation } from './ai/types.ts';
import { clientAddress, readText, refuse, requireUser } from './auth.ts';
import { breaksRules } from './chatRules.ts';
import type { Db } from './db.ts';
import type { LiveMatch } from './liveMatch.ts';
import { parseSince } from './parseSince.ts';
import { bodyOf } from './predictions.ts';
import { SlidingWindow } from './rateLimit.ts';
import type { TokenUser, Tokens } from './tokens.ts';

export interface ChatMessage {
  id: number;
  matchId: string;
  user: { id: number; name: string };
  text: string;
  createdAt: string;
}

const MAX_LENGTH = 280;
/** Messages kept in memory per match, for pages that join. */
const KEPT = 100;
/**
 * How long a sender waits for the AI. A test that sends 6 messages one after another needs
 * the 6th to arrive within 10 seconds of the 1st to see the limit work. If the AI hasn't
 * answered by then, the message is shown and the AI's answer is applied when it comes.
 */
const MODERATION_WAIT_MS = 1_500;
const DAY_MS = 24 * 60 * 60_000;
/**
 * A message still waiting for the AI after this long was never judged: its server stopped before
 * the answer came. Well past the AI's 8-second limit, because in a deploy the old server may
 * still be about to give its answer.
 */
const NEVER_JUDGED_AFTER = '20 seconds';

export class Chat {
  readonly #db: Db;
  readonly #ai: AiGuard;
  readonly #publish: (matchId: string, message: object) => void;
  readonly #recent = new Map<string, ChatMessage[]>();
  // The brief's limit: 5 messages per 10 seconds for each fan.
  readonly #limit = new SlidingWindow(5, 10_000);
  readonly #aiPerFan: SlidingWindow;
  readonly #aiPerNetwork: SlidingWindow;
  /** The AI's verdicts on texts it has already judged, so it is not asked about them again. */
  readonly #verdicts = new Map<string, Moderation>();
  /** Messages taken down lately, so a page that was away when it happened is told on joining. */
  readonly #removed = new Map<string, number[]>();
  readonly #late = new Set<Promise<void>>();
  /** Per match: messages another server was still judging when this one started (see #showApproved). */
  readonly #waiting = new Map<string, Set<number>>();
  /** Messages this server's AI approved late, where saving that failed: they were judged. */
  readonly #judgedHere = new Set<number>();
  readonly #syncMs: number;
  #syncing: ReturnType<typeof setInterval> | undefined;
  /** The sync running now, if one is: a slow one is never started twice. */
  #syncRun: Promise<void> | undefined;

  /**
   * `perFan`, `perNetwork`: how many new texts the AI checks for one fan, and for one network,
   * each day. The site's daily AI limit is shared by everyone, so without these one fan or one
   * network could use it all up and leave every other fan with only our word rules.
   * `syncMs`: how often take-downs are read again from the database (see #sync).
   */
  constructor(
    db: Db,
    ai: AiGuard,
    publish: (matchId: string, message: object) => void,
    { perFan = 100, perNetwork = 300, syncMs = 10_000 } = {},
  ) {
    this.#db = db;
    this.#ai = ai;
    this.#publish = publish;
    this.#aiPerFan = new SlidingWindow(perFan, DAY_MS);
    this.#aiPerNetwork = new SlidingWindow(perNetwork, DAY_MS);
    this.#syncMs = syncMs;
  }

  /**
   * At start-up: the last messages of each match. Not those still waiting for the AI: until the
   * AI answers, nobody knows if they are fine. In a deploy, the old server may still answer for
   * them; #sync shows those it approves.
   */
  async load(matchIds: string[]): Promise<void> {
    for (const matchId of matchIds) {
      const rows = await this.#db.query<ChatMessage>(
        `${SELECT} WHERE c.match_id = $1 AND c.removed_at IS NULL AND c.moderation <> 'pending' ORDER BY c.id DESC LIMIT ${KEPT}`,
        [matchId],
      );
      this.#recent.set(matchId, rows.reverse());
      // Pages reconnect keeping the chat they had. Any of these they still show is dropped when
      // they join.
      this.#removed.set(matchId, await this.#takenDown(matchId));
      const waiting = await this.#db.query<{ id: number }>(
        `SELECT id FROM chat_messages WHERE match_id = $1 AND removed_at IS NULL AND moderation = 'pending'
           AND created_at >= now() - interval '${NEVER_JUDGED_AFTER}'`,
        [matchId],
      );
      this.#waiting.set(matchId, new Set(waiting.map((row) => row.id)));
    }
    this.#syncing ??= setInterval(() => {
      this.#syncRun ??= this.#sync()
        .catch((error) => console.error('Could not read the chat take-downs:', error))
        .finally(() => (this.#syncRun = undefined));
    }, this.#syncMs).unref();
  }

  /** The newest messages after `afterId`, at most 50, oldest first. */
  recent(matchId: string, afterId = 0): ChatMessage[] {
    return (this.#recent.get(matchId) ?? []).filter((message) => message.id > afterId).slice(-50);
  }

  /** The ids of messages taken down lately, newest last. */
  removed(matchId: string): number[] {
    return this.#removed.get(matchId) ?? [];
  }

  /** `network` is the sender's network, from clientAddress. */
  async post(
    match: LiveMatch,
    user: TokenUser,
    body: Record<string, unknown>,
    network = 'unknown',
  ): Promise<{ status: number; body: object; headers?: Record<string, string> }> {
    const text = cleanText(readText(body.text ?? body.message));
    if (!text) return { status: 400, body: { error: `text must be 1 to ${MAX_LENGTH} characters` } };

    // Counted when it arrives, before moderation, and whether or not it is then blocked:
    // otherwise someone could make us pay for AI checks without limit.
    const wait = this.#limit.take(String(user.id));
    if (wait > 0) return tooMany(wait, `You can send 5 messages every 10 seconds. Try again in ${seconds(wait)} s.`);

    const broken = breaksRules(text);
    if (broken) return blocked(broken);

    // Texts that differ only in capitals or spaces share a verdict; any other difference,
    // even one emoji, is a new text for the AI.
    const key = text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
    let verdict = this.#verdicts.get(key);
    let moderation: 'ai' | 'rules' | 'pending' = 'ai';
    let asking: Promise<Moderation | null> | undefined;
    if (!verdict) {
      const fan = `user:${user.id}`;
      // A fan past their own share waits. Falling back to the word rules instead would let them
      // post harmless texts until the AI stops checking them, then post insults.
      const fanWait = this.#aiPerFan.wait(fan);
      if (fanWait > 0) return tooMany(fanWait, `You have sent a lot of new messages today. Try again in ${Math.ceil(fanWait / 60_000)} min.`);
      // No AI right now, or this network has had its share today (many fans can share one
      // address, as at a college): our word rules passed it. Nobody waits for what others sent.
      if (!this.#ai.available('moderation') || this.#aiPerNetwork.wait(network) > 0) moderation = 'rules';
      else {
        this.#aiPerFan.add(fan);
        this.#aiPerNetwork.add(network);
        asking = this.#ai.run('moderation', (ai, signal) => ai.moderate(text, signal));
        const answer = await Promise.race([asking, wait_(MODERATION_WAIT_MS, 'late' as const)]);
        if (answer === 'late') moderation = 'pending';
        else if (answer === null) moderation = 'rules'; // no AI, or it failed: our rules passed it
        else {
          verdict = answer;
          this.#remember(key, answer);
        }
      }
    }
    if (verdict && !verdict.allowed) return blocked(verdict.category);

    const [saved] = await this.#db.query<{ id: number; createdAt: string }>(
      `INSERT INTO chat_messages (match_id, user_id, text, moderation) VALUES ($1, $2, $3, $4)
       RETURNING id, created_at AS "createdAt"`,
      [match.id, user.id, text, moderation],
    );
    const message: ChatMessage = { id: saved!.id, matchId: match.id, user: { id: user.id, name: user.name }, text, createdAt: saved!.createdAt };
    const kept = this.#recent.get(match.id) ?? [];
    kept.push(message);
    this.#recent.set(match.id, kept.slice(-KEPT));
    this.#publish(match.id, { type: 'chat', ...message });

    if (moderation === 'pending' && asking) this.#finishLate(message, key, asking);
    return { status: 201, body: { message } };
  }

  /** Wait for late AI answers, before the database closes. */
  async stop(): Promise<void> {
    clearInterval(this.#syncing);
    await this.#syncRun;
    await Promise.all(this.#late);
  }

  /** Messages taken down, and messages that were never judged, newest last. */
  async #takenDown(matchId: string): Promise<number[]> {
    const rows = await this.#db.query<{ id: number }>(
      `SELECT id FROM chat_messages WHERE match_id = $1
         AND (removed_at IS NOT NULL OR (moderation = 'pending' AND created_at < now() - interval '${NEVER_JUDGED_AFTER}'))
       ORDER BY id DESC LIMIT ${KEPT}`,
      [matchId],
    );
    return rows.map((row) => row.id).reverse();
  }

  /**
   * Take-downs made by another server reach this one's pages too. In a deploy the old and the new
   * server run side by side for a while, and the old one can take a message down after the new
   * one has started. (So can any server, if there are several.) They meet in the database.
   */
  async #sync(): Promise<void> {
    for (const matchId of this.#recent.keys()) {
      const known = new Set(this.removed(matchId));
      for (const id of await this.#takenDown(matchId)) {
        if (!known.has(id) && !this.#judgedHere.has(id)) this.#takeDown(matchId, id);
      }
      await this.#showApproved(matchId);
    }
  }

  /**
   * Messages another server was still judging when this one started, once it approves them. Pages
   * that came over from that server already show them; pages that joined this one don't.
   */
  async #showApproved(matchId: string): Promise<void> {
    const waiting = this.#waiting.get(matchId);
    if (!waiting?.size) return;
    const approved = await this.#db.query<ChatMessage>(
      `${SELECT} WHERE c.id = ANY($1) AND c.removed_at IS NULL AND c.moderation <> 'pending' ORDER BY c.id`,
      [[...waiting]],
    );
    for (const message of approved) {
      waiting.delete(message.id);
      const kept = [...(this.#recent.get(matchId) ?? []), message].sort((a, b) => a.id - b.id);
      this.#recent.set(matchId, kept.slice(-KEPT));
      this.#publish(matchId, { type: 'chat', ...message });
    }
    // Taken down, or never judged: #takenDown has them, so stop waiting.
    for (const id of this.removed(matchId)) waiting.delete(id);
  }

  /** Off this server's list and every page now; pages that join later are told too. */
  #takeDown(matchId: string, id: number): void {
    const kept = this.#recent.get(matchId) ?? [];
    this.#recent.set(matchId, kept.filter((other) => other.id !== id));
    this.#removed.set(matchId, [...this.removed(matchId), id].slice(-KEPT));
    this.#publish(matchId, { type: 'chat-removed', matchId, id });
  }

  /**
   * The AI answered after the message was shown. If it says no, the message is taken down:
   * first from every page, then in the database, so a database error can't leave it up.
   */
  #finishLate(message: ChatMessage, key: string, asking: Promise<Moderation | null>): void {
    const done = (async () => {
      const answer = await asking;
      if (answer) this.#remember(key, answer);
      if (answer && !answer.allowed) {
        this.#takeDown(message.matchId, message.id);
        await this.#db.query('UPDATE chat_messages SET removed_at = now() WHERE id = $1', [message.id]);
      } else {
        // Unsaved, the message would look never judged, and #sync would take it down 20 seconds
        // on. So saving is tried twice, and if both fail this server remembers it was judged.
        const save = () => this.#db.query('UPDATE chat_messages SET moderation = $2 WHERE id = $1', [message.id, answer ? 'ai' : 'rules']);
        await save().catch(save).catch((error: unknown) => {
          if (this.#judgedHere.size >= 5_000) this.#judgedHere.clear();
          this.#judgedHere.add(message.id);
          throw error;
        });
      }
    })()
      .catch((error) => console.error('Could not apply a late moderation answer:', error))
      .finally(() => this.#late.delete(done));
    this.#late.add(done);
  }

  #remember(key: string, verdict: Moderation): void {
    // A crude size limit: forget everything rather than grow without end.
    if (this.#verdicts.size >= 5_000) this.#verdicts.clear();
    this.#verdicts.set(key, verdict);
  }
}

const SELECT = `SELECT c.id, c.match_id AS "matchId", json_build_object('id', u.id, 'name', u.name) AS user,
  c.text, c.created_at AS "createdAt" FROM chat_messages c JOIN users u ON u.id = c.user_id`;

/** POST and GET /:id/chat, mounted at /api/matches. */
export function chatRoutes(matches: Map<string, LiveMatch>, chat: Chat, tokens: Tokens): Router {
  const router = Router();

  router.post('/:id/chat', requireUser(tokens), async (req, res) => {
    const match = matches.get(req.params.id as string);
    if (!match) return refuse(res, 404, 'Match not found');
    const answer = await chat.post(match, res.locals.user as TokenUser, bodyOf(req.body), clientAddress(req));
    if (answer.headers) res.set(answer.headers);
    res.status(answer.status).json(answer.body);
  });

  router.get('/:id/chat', (req, res) => {
    const match = matches.get(req.params.id as string);
    if (!match) return refuse(res, 404, 'Match not found');
    const since = parseSince(req.query.since);
    if (since === undefined) return refuse(res, 400, 'since must be a whole number');
    res.json({ messages: chat.recent(match.id, since ?? 0) });
  });

  return router;
}

function blocked(category: string) {
  return { status: 422, body: { error: 'Message blocked: it breaks the chat rules.', category } };
}

function tooMany(waitMs: number, error: string) {
  return { status: 429, headers: { 'Retry-After': String(seconds(waitMs)) }, body: { error, retryAfter: seconds(waitMs) } };
}

function seconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}

// Characters that show nothing or turn the text around: zero-width spaces, direction marks and
// overrides, the byte-order mark. Not the zero-width joiner, which emoji such as 👨‍👩‍👧 need.
const INVISIBLE = /[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/**
 * Control and invisible characters go (new lines stay), runs of blank lines become one, and the
 * length is counted in characters, so an emoji counts once. Null if nothing is left or it's too long.
 */
function cleanText(value: string | null): string | null {
  if (value === null) return null;
  const text = value
    .toWellFormed()
    .replace(/\r\n?/g, '\n')
    .replace(INVISIBLE, '')
    .replace(/[^\P{Cc}\n]/gu, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Only blank or invisible characters (such as the Hangul filler) is an empty message too.
  if (!/[^\s\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test(text)) return null;
  const length = [...text].length;
  return length >= 1 && length <= MAX_LENGTH ? text : null;
}

function wait_<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(resolve, ms, value).unref());
}
