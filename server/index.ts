import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ClaudeAi } from './ai/claude.ts';
import { MIN_PASSWORD } from './auth.ts';
import { openDb } from './db.ts';
import { startServer } from './startServer.ts';

const production = process.env.NODE_ENV === 'production';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl && production) {
  throw new Error('DATABASE_URL must be set in production, or every deploy would lose the data');
}

// The secret that signs sign-in tokens. Without one, a random secret is made, and everyone is
// signed out whenever the server restarts. That's fine on a laptop but not on the live site.
let authSecret = process.env.AUTH_SECRET;
if (!authSecret || authSecret.length < 32) {
  if (production) throw new Error('AUTH_SECRET must be set in production, at least 32 characters long');
  authSecret = randomBytes(32).toString('base64url');
}

const { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME } = process.env;
if (Boolean(ADMIN_EMAIL) !== Boolean(ADMIN_PASSWORD)) {
  throw new Error('Set both ADMIN_EMAIL and ADMIN_PASSWORD, or neither');
}
if (ADMIN_PASSWORD && ADMIN_PASSWORD.length < MIN_PASSWORD) {
  throw new Error(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD} characters`);
}

// The AI service. Without a key, everything still works: chat uses only our own rules,
// commentary and summaries are written by our code, and Ask answers the common questions.
const ai = process.env.ANTHROPIC_API_KEY && process.env.AI !== 'off' ? new ClaudeAi(process.env.AI_MODEL || undefined) : null;

const localData = fileURLToPath(new URL('../.data/postgres', import.meta.url));
// Two sets of connections to one database: 2 that only the simulator uses, so the next ball
// never waits behind other queries, and 8 for everything else. PGlite has one connection anyway.
const db = await openDb(databaseUrl, localData, 8);
const ballDb = databaseUrl ? await openDb(databaseUrl, localData, 2) : db;
const server = await startServer({
  db,
  ballDb,
  port: Number(process.env.PORT || 8080),
  // The brief asks for a ball at least every 3 seconds, so half a second is left for a slow save.
  // A save stuck on a dead connection is given up after a second and tried again on a new one,
  // so even then there is only one wait of about 4 seconds.
  ballIntervalMs: 2_500,
  authSecret,
  admin: ADMIN_EMAIL && ADMIN_PASSWORD ? { email: ADMIN_EMAIL, password: ADMIN_PASSWORD, name: ADMIN_NAME } : undefined,
  trustProxy: Number(process.env.TRUST_PROXY ?? 1),
  ai,
});
console.log(
  `Krikbuzz Live is on http://localhost:${server.port} (${databaseUrl ? 'Postgres' : 'local PGlite'}, ${ai ? 'AI on' : 'AI off: no ANTHROPIC_API_KEY'})`,
);

// Render's free plan stops a server that has had no visitors for 15 minutes, and the match stops
// with it until the next visitor wakes it, about a minute later. A request to our own public
// address every 10 minutes counts as a visitor. Render gives 750 free hours a month, enough for
// one server all month. RENDER_EXTERNAL_URL is set by Render.
const keepAwake = process.env.KEEP_AWAKE === 'on' ? process.env.RENDER_EXTERNAL_URL : undefined;
if (keepAwake) setInterval(() => void fetch(`${keepAwake}/api/health`).catch(() => {}), 10 * 60_000).unref();

let stopping = false;
async function shutDown() {
  if (stopping) return;
  stopping = true;
  await server.stop();
  await db.close();
  if (ballDb !== db) await ballDb.close();
  process.exit(0);
}
process.on('SIGTERM', shutDown);
process.on('SIGINT', shutDown);
