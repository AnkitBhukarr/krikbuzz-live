// The only shape of AI the rest of the server knows. One file implements it for the chosen AI
// service, the tests implement it with a fake, and with no AI configured there is none at all:
// every feature then uses its fallback, which works without AI.

export type ModerationCategory = 'none' | 'harassment' | 'hate' | 'sexual' | 'violence' | 'self_harm' | 'personal_info' | 'spam';

export interface Moderation {
  allowed: boolean;
  category: ModerationCategory;
}

/** What a question to "Ask the match" is about. The AI picks one; it never writes the answer. */
export const INTENTS = [
  'score',
  'chase',
  'top_batters',
  'top_bowlers',
  'player',
  'wickets',
  'boundaries',
  'extras',
  'current_players',
  'last_over',
  'result',
  'unanswerable',
] as const;
export type Intent = (typeof INTENTS)[number];

export interface QuestionReading {
  intent: Intent;
  /** One of the match's players, exactly as written, for the 'player' intent. */
  player: string | null;
  team: string | null;
}

export interface InningsSummary {
  headline: string;
  highlights: string[];
}

export interface MatchAi {
  /** Whether a chat message is fine to show. */
  moderate(text: string, signal: AbortSignal): Promise<Moderation>;
  /** One line of commentary, from the facts of one ball and nothing else. */
  commentate(facts: object, signal: AbortSignal): Promise<string>;
  /** A line for each of several balls, in the same order. Null where the AI left one out. */
  commentateMany(balls: object[], signal: AbortSignal): Promise<(string | null)[]>;
  /** Which of the INTENTS a question is, and which player or team it names. */
  readQuestion(question: string, cast: { teams: string[]; players: string[] }, signal: AbortSignal): Promise<QuestionReading>;
  /** A headline and three highlights for a finished innings, from its facts. */
  summarizeInnings(facts: object, signal: AbortSignal): Promise<InningsSummary>;
}
