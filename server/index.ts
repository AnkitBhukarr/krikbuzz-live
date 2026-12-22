import { fileURLToPath } from 'node:url';
import { openDb } from './db.ts';
import { startServer } from './startServer.ts';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl && process.env.NODE_ENV === 'production') {
  throw new Error('DATABASE_URL must be set in production, or every deploy would lose the data');
}

const localData = fileURLToPath(new URL('../.data/postgres', import.meta.url));
const db = await openDb(databaseUrl, localData);
const server = await startServer({
  db,
  port: Number(process.env.PORT || 8080),
  // The brief asks for a ball at least every 3 seconds, so half a second is left for a slow save.
  // A save stuck on a dead connection is given up after a second and tried again on a new one,
  // so even then there is only one wait of about 4 seconds.
  ballIntervalMs: 2_500,
});
console.log(`Krikbuzz Live is on http://localhost:${server.port} (${databaseUrl ? 'Postgres' : 'local PGlite'})`);

let stopping = false;
async function shutDown() {
  if (stopping) return;
  stopping = true;
  await server.stop();
  await db.close();
  process.exit(0);
}
process.on('SIGTERM', shutDown);
process.on('SIGINT', shutDown);
