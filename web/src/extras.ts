// Everything the socket sends besides balls, for pages that ask for extras.

export interface ChatMessage {
  id: number;
  matchId: string;
  user: { id: number; name: string };
  text: string;
  createdAt: string;
}

export interface Line {
  seq: number;
  text: string;
  source: 'ai' | 'plain';
}

export interface Summary {
  loop: number;
  innings: number;
  headline: string;
  highlights: string[];
  source: 'ai' | 'plain';
}

export interface Leader {
  rank: number;
  userId: number;
  name: string;
  points: number;
  predictions: number;
  exact: number;
  close: number;
}

export interface Extras {
  /** Commentary by ball seq. */
  lines: Record<number, Line>;
  /** Oldest first. */
  chat: ChatMessage[];
  leaders: Leader[];
  summaries: Summary[];
  /** Whether the socket has sent what a joining page gets. Until then, empty lists mean "loading". */
  joined: boolean;
  /**
   * Ids of messages taken down. A copy that arrives after the take-down is not shown: the
   * sender's own page can get one, when the server's answer to "send" comes last.
   */
  removed: number[];
}

export const NO_EXTRAS: Extras = { lines: {}, chat: [], leaders: [], summaries: [], joined: false, removed: [] };

/**
 * The summaries to show while match `loop` is played: its own, or the last match's until it
 * has one. The summary of the innings that ends a match arrives after the next match has
 * started, so without this it would be gone before anyone could read it.
 */
export function summariesFor(summaries: Summary[], loop: number): { summaries: Summary[]; lastMatch: boolean } {
  const thisMatch = summaries.filter((summary) => summary.loop === loop);
  if (thisMatch.length > 0) return { summaries: thisMatch, lastMatch: false };
  return { summaries: summaries.filter((summary) => summary.loop === loop - 1), lastMatch: true };
}

/**
 * Add one message from the socket. A page that reconnects is sent recent chat, every line and
 * the summaries again, so each is added only once.
 */
export function withExtra(extras: Extras, message: { type: string; [key: string]: unknown }): Extras {
  switch (message.type) {
    case 'commentary': {
      let lines = { ...extras.lines };
      for (const line of message.lines as Line[]) lines[line.seq] = line;
      // Two matches are about 500 balls. Forget lines well before that.
      const seqs = Object.keys(lines).map(Number);
      if (seqs.length > 1_200) lines = Object.fromEntries(seqs.sort((a, b) => a - b).slice(-600).map((seq) => [seq, lines[seq]!]));
      return { ...extras, lines };
    }
    case 'chat': {
      const { type: _type, ...chat } = message as unknown as ChatMessage & { type: string };
      if (extras.removed.includes(chat.id) || extras.chat.some((other) => other.id === chat.id)) return extras;
      return { ...extras, chat: [...extras.chat, chat].sort((a, b) => a.id - b.id).slice(-100) };
    }
    case 'chat-removed': {
      const id = message.id as number;
      const removed = extras.removed.includes(id) ? extras.removed : [...extras.removed, id].slice(-100);
      return { ...extras, chat: extras.chat.filter((other) => other.id !== id), removed };
    }
    case 'leaderboard': // the first thing a joining page is sent
      return { ...extras, leaders: message.top as Leader[], joined: true };
    case 'summary': {
      const { type: _type, matchId: _matchId, ...summary } = message as unknown as Summary & { type: string; matchId: string };
      const others = extras.summaries.filter((other) => other.loop !== summary.loop || other.innings !== summary.innings);
      return { ...extras, summaries: [...others, summary].sort((a, b) => a.loop - b.loop || a.innings - b.innings) };
    }
    default:
      return extras;
  }
}
