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
}

export const NO_EXTRAS: Extras = { lines: {}, chat: [], leaders: [], summaries: [] };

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
      if (extras.chat.some((other) => other.id === chat.id)) return extras;
      return { ...extras, chat: [...extras.chat, chat].sort((a, b) => a.id - b.id).slice(-100) };
    }
    case 'chat-removed':
      return { ...extras, chat: extras.chat.filter((other) => other.id !== message.id) };
    case 'leaderboard':
      return { ...extras, leaders: message.top as Leader[] };
    case 'summary': {
      const { type: _type, matchId: _matchId, ...summary } = message as unknown as Summary & { type: string; matchId: string };
      const others = extras.summaries.filter((other) => other.loop !== summary.loop || other.innings !== summary.innings);
      return { ...extras, summaries: [...others, summary].sort((a, b) => a.loop - b.loop || a.innings - b.innings) };
    }
    default:
      return extras;
  }
}
