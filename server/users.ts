import type { Db } from './db.ts';

export type Role = 'fan' | 'admin';

/** A user as the API shows them. It never includes the password hash. */
export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
}

/**
 * The key that makes an email unique "whatever its capitals". It is made here and only here,
 * so sign-up, login and the login limits always agree. (Postgres's lower() and JavaScript's
 * toLowerCase() disagree on a few letters, such as the Greek final sigma.)
 */
export function emailKey(email: string): string {
  return email.toLowerCase();
}

/** Every database query about users. */
export class UserStore {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** Add a fan. Returns null if the email is taken, in any mix of capitals. */
  async create(email: string, name: string, passwordHash: string): Promise<User | null> {
    // "Is the email free?" and "take it" happen in one statement, so two sign-ups with the
    // same email at the same moment can't both succeed: the UNIQUE constraint decides.
    const rows = await this.#db.query<User>(
      `INSERT INTO users (email, email_key, name, password_hash) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email_key) DO NOTHING RETURNING id, email, name, role`,
      [email, emailKey(email), name, passwordHash],
    );
    return rows[0] ?? null;
  }

  /** `key` comes from emailKey(). */
  async findByEmail(key: string): Promise<{ user: User; passwordHash: string } | null> {
    const rows = await this.#db.query<User & { password_hash: string }>(
      'SELECT id, email, name, role, password_hash FROM users WHERE email_key = $1',
      [key],
    );
    const row = rows[0];
    if (!row) return null;
    return { user: { id: row.id, email: row.email, name: row.name, role: row.role }, passwordHash: row.password_hash };
  }

  /**
   * Create the admin account from the server's settings, or bring an existing account into
   * line with them. Admins can't sign up through the API: only whoever runs the server can
   * make one.
   */
  async saveAdmin(email: string, name: string, passwordHash: string): Promise<void> {
    const key = emailKey(email);
    // There is one admin: the one in the settings. If the setting has changed, the old account
    // becomes a fan, so its old password can no longer run the match.
    await this.#db.query(`UPDATE users SET role = 'fan' WHERE role = 'admin' AND email_key <> $1`, [key]);
    await this.#db.query(
      `INSERT INTO users (email, email_key, name, password_hash, role) VALUES ($1, $2, $3, $4, 'admin')
       ON CONFLICT (email_key) DO UPDATE SET email = $1, name = $3, password_hash = $4, role = 'admin'`,
      [email, key, name, passwordHash],
    );
  }
}
