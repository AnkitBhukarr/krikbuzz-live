import { ClaudeAi } from './claude.ts';
import { GeminiAi } from './gemini.ts';
import type { MatchAi } from './types.ts';

/** The AI service whose key is set, or null for none: every feature then uses its fallback. */
export function chooseAi(env: NodeJS.ProcessEnv = process.env): MatchAi | null {
  if (env.AI === 'off') return null;
  const model = env.AI_MODEL?.trim() || undefined; // undefined: the service's own default
  const geminiKey = env.GEMINI_API_KEY?.trim(); // a pasted key often brings a space or new line
  if (geminiKey) return new GeminiAi(geminiKey, model);
  if (env.ANTHROPIC_API_KEY) return new ClaudeAi(model);
  return null;
}
