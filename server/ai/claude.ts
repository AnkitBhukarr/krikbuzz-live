import Anthropic from '@anthropic-ai/sdk';
import { PromptedAi } from './jobs.ts';

// Sends our requests to Claude, through Anthropic's official SDK. Every answer comes back as
// JSON in a fixed shape (structured outputs).

export class ClaudeAi extends PromptedAi {
  readonly #client: Anthropic;
  readonly #model: string;

  /**
   * The API key comes from ANTHROPIC_API_KEY. No retries: our guard decides what happens when
   * a call fails, and every feature has a fallback. The tests pass in a client of their own.
   */
  constructor(model = 'claude-opus-5-5', client = new Anthropic({ maxRetries: 0 })) {
    super();
    this.#client = client;
    this.#model = model;
  }

  protected async ask<T>(system: string, user: string, schema: Record<string, unknown>, signal: AbortSignal): Promise<T> {
    const response = await this.#client.beta.messages.create(
      {
        model: this.#model,
        max_tokens: 4_000,
        system,
        // A broken character (half of an emoji) would make the API refuse the whole request.
        messages: [{ role: 'user', content: user.toWellFormed() }],
        // Short tasks: little thinking needed. The answer must match the schema.
        output_config: { effort: 'low', format: { type: 'json_schema', schema } },
        // If Claude's safety checks decline a request, the API retries it on another model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      },
      { signal },
    );
    if (response.stop_reason !== 'end_turn') throw new Error(`Claude stopped early (${response.stop_reason})`);
    const text = response.content.find((block) => block.type === 'text');
    if (!text || text.type !== 'text') throw new Error('Claude sent no text');
    return JSON.parse(text.text) as T;
  }
}
