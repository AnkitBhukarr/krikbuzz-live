import { PromptedAi, RefusedToRead } from './jobs.ts';

// Sends our requests to Google's Gemini, which has a free plan. One request is one HTTP POST,
// so this uses Node's own fetch and no extra package.

const API = 'https://generativelanguage.googleapis.com/v1beta/models';

// Each model has its own free limit: 15 requests a minute and 500 a day (December 2026). Chat and
// Ask, where a fan is waiting, use the one that answers in about half a second. Commentary and
// summaries, where nobody waits, use the other, so they can't use up the chat's requests.
const MODEL = 'gemini-3.5-flash-lite';
const QUICK_MODEL = 'gemini-3.1-flash-lite';

/**
 * Gemini can refuse to read a text by itself. That is off, because judging abusive messages is
 * the very job we give it. Google still refuses some texts whatever we set.
 */
const SAFETY_OFF = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT'].map(
  (category) => ({ category, threshold: 'OFF' }),
);

/** The parts of Gemini's answer that we read. */
interface GeminiAnswer {
  error?: { message?: string };
  promptFeedback?: { blockReason?: string };
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
}

export class GeminiAi extends PromptedAi {
  readonly #key: string;
  readonly #model: string | undefined;
  readonly #fetch: typeof fetch;

  /** `model` is used for every job, in place of the two above. The tests pass in a fetch of their own. */
  constructor(key: string, model?: string, fetcher: typeof fetch = fetch) {
    super();
    this.#key = key;
    this.#model = model;
    this.#fetch = fetcher;
  }

  protected async ask<T>(system: string, user: string, schema: Record<string, unknown>, signal: AbortSignal, quick = false): Promise<T> {
    const model = this.#model ?? (quick ? QUICK_MODEL : MODEL);
    const response = await this.#fetch(`${API}/${model}:generateContent`, {
      method: 'POST',
      // The key goes in a header, never in the address, because addresses end up in logs.
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.#key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        // A broken character (half of an emoji) could make the API refuse the whole request.
        contents: [{ role: 'user', parts: [{ text: user.toWellFormed() }] }],
        generationConfig: {
          maxOutputTokens: 4_000,
          // Short tasks: little thinking needed. The answer must match the schema.
          thinkingConfig: { thinkingLevel: 'MINIMAL' },
          responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema } },
        },
        safetySettings: SAFETY_OFF,
      }),
      signal,
    });
    const answer = (await response.json().catch(() => ({}))) as GeminiAnswer;
    if (!response.ok) throw new Error(`Gemini answered ${response.status}: ${answer.error?.message ?? 'no reason given'}`);

    const blocked = answer.promptFeedback?.blockReason;
    if (blocked === 'SAFETY' || blocked === 'PROHIBITED_CONTENT' || blocked === 'BLOCKLIST') throw new RefusedToRead(`Gemini refused to read it (${blocked})`);
    const candidate = answer.candidates?.[0];
    if (candidate?.finishReason !== 'STOP') throw new Error(`Gemini stopped early (${candidate?.finishReason ?? blocked ?? 'no answer'})`);
    const parts = candidate.content?.parts ?? [];
    return JSON.parse(parts.map((part) => (part.thought ? '' : (part.text ?? ''))).join('')) as T;
  }
}
