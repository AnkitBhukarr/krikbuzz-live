import { mkdir, readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';

export interface Db {
  query<Row>(sql: string, params?: unknown[]): Promise<Row[]>;
  close(): Promise<void>;
}

/**
 * With a DATABASE_URL we use a normal Postgres server. Without one we use PGlite,
 * which is Postgres compiled to run inside Node, so the project works on a laptop
 * with nothing to install. The SQL is the same for both.
 */
export async function openDb(url: string | undefined, localDir?: string, connections = 10): Promise<Db> {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  return url ? openPostgres(url, schema, connections) : openPglite(localDir, schema);
}

async function openPostgres(url: string, schema: string, connections: number): Promise<Db> {
  // Our queries take milliseconds. One that takes a second is on a dead connection, and
  // giving up on it lets the next try use a new one.
  const pool = new pg.Pool({ connectionString: url, max: connections, connectionTimeoutMillis: 5_000, query_timeout: 1_000 });
  // An idle connection can drop at any time. Without a listener that would crash the server.
  pool.on('error', (error) => console.error('Idle database connection failed:', error.message));

  // The database can be away for a minute during maintenance. We wait for it, because a host
  // stops restarting a server that keeps quitting.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await pool.query(schema);
      break;
    } catch (error) {
      // The first error and every 15th after it, so a lasting problem such as a wrong password
      // stays visible without filling the log.
      if (attempt % 15 === 1) console.error('Waiting for the database. The error was:', error);
      await sleep(2_000);
    }
  }

  return {
    query: async <Row>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as Row[],
    close: () => pool.end(),
  };
}

async function openPglite(localDir: string | undefined, schema: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (localDir) await mkdir(localDir, { recursive: true });
  const lite = await PGlite.create(localDir);
  await lite.exec(schema);
  return {
    query: async <Row>(sql: string, params: unknown[] = []) => (await lite.query<Row>(sql, params)).rows,
    close: () => lite.close(),
  };
}
