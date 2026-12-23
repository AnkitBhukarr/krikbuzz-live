// Writes the AI commentary line for every ball of every scripted match, before the site goes
// live, so fans see AI lines from the first ball and the AI is hardly called afterwards.
// Like the server, it saves a refusal for a line our checks refuse, so the AI is not asked
// about that ball again and it keeps our plain line. Balls already saved, as a line or a
// refusal, are skipped, so it is safe to run again: that retries only the balls where the AI
// failed. It needs the same DATABASE_URL and ANTHROPIC_API_KEY as the site.
//
//   node scripts/warmAi.ts
import { fileURLToPath } from 'node:url';
import { ClaudeAi } from '../server/ai/claude.ts';
import { checkedLine, factsOf, keyOf } from '../server/commentary.ts';
import { openDb } from '../server/db.ts';
import { SCRIPT_COUNT, scriptFor } from '../server/matchScript.ts';

if (!process.env.ANTHROPIC_API_KEY) throw new Error('Set ANTHROPIC_API_KEY first');
const db = await openDb(process.env.DATABASE_URL, fileURLToPath(new URL('../.data/postgres', import.meta.url)), 4);
const ai = new ClaudeAi(process.env.AI_MODEL || undefined);

const facts = [];
for (let loop = 0; loop < SCRIPT_COUNT; loop += 1) for (const delivery of scriptFor(loop).deliveries) facts.push(factsOf(delivery));
const saved = new Set((await db.query<{ key: string }>(`SELECT key FROM ai_texts WHERE key LIKE 'commentary:%'`)).map((row) => row.key));
const todo = facts.filter((fact) => !saved.has(keyOf(fact)));
console.log(`${facts.length} balls, ${facts.length - todo.length} already done, ${todo.length} to write.`);

let written = 0;
let refused = 0;
let failed = 0;
async function worker(): Promise<void> {
  for (let fact = todo.shift(); fact; fact = todo.shift()) {
    try {
      const checked = checkedLine(await ai.commentate(fact, AbortSignal.timeout(30_000)), fact);
      await db.query('INSERT INTO ai_texts (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING', [keyOf(fact), JSON.stringify(checked)]);
      if ('text' in checked) written += 1;
      else refused += 1;
    } catch (error) {
      console.error((error as Error).message);
      failed += 1;
    }
    if ((written + refused + failed) % 50 === 0) console.log(`${written} written, ${refused} refused by our checks, ${failed} failed`);
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
console.log(`Done: ${written} written, ${refused} refused by our checks (those balls keep a plain line), ${failed} failed (tried again next run).`);
await db.close();
