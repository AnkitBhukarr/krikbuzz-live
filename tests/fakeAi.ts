import { setTimeout as sleep } from 'node:timers/promises';
import type { InningsSummary, MatchAi, Moderation, QuestionReading } from '../server/ai/types.ts';

/** An AI for tests: it answers whatever the test says, as slowly as the test says, or fails. */
export class FakeAi implements MatchAi {
  delayMs = 0;
  failing = false;
  calls: { method: string; input: unknown }[] = [];
  moderation: (text: string) => Moderation = () => ({ allowed: true, category: 'none' });
  commentary: (facts: Record<string, unknown>) => string = (facts) => `${facts.bowler} to ${facts.striker}: ${facts.what}.`;
  reading: (question: string) => QuestionReading = () => ({ intent: 'unanswerable', player: null, team: null });
  summary: (facts: Record<string, unknown>) => InningsSummary = () => ({ headline: 'A headline', highlights: ['One', 'Two', 'Three'] });

  async #answer<T>(method: string, input: unknown, signal: AbortSignal, make: () => T): Promise<T> {
    this.calls.push({ method, input });
    if (this.delayMs > 0) await sleep(this.delayMs, undefined, { signal });
    if (this.failing) throw new Error('The fake AI is failing on purpose');
    return make();
  }

  count(method: string): number {
    return this.calls.filter((call) => call.method === method).length;
  }

  moderate(text: string, signal: AbortSignal) {
    return this.#answer('moderate', text, signal, () => this.moderation(text));
  }

  commentate(facts: object, signal: AbortSignal) {
    return this.#answer('commentate', facts, signal, () => this.commentary(facts as Record<string, unknown>));
  }

  commentateMany(balls: object[], signal: AbortSignal) {
    return this.#answer('commentateMany', balls, signal, () => balls.map((facts) => this.commentary(facts as Record<string, unknown>)));
  }

  readQuestion(question: string, _cast: { teams: string[]; players: string[] }, signal: AbortSignal) {
    return this.#answer('readQuestion', question, signal, () => this.reading(question));
  }

  summarizeInnings(facts: object, signal: AbortSignal) {
    return this.#answer('summarizeInnings', facts, signal, () => this.summary(facts as Record<string, unknown>));
  }
}
