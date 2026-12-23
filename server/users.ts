import type { Db } from './db.ts';

export type Role = 'fan' | 'admin';

/** A user as the API shows them. It never includes the password hash. */
export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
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
      `INSERT INTO users (email, email_key, name, password_hash) VALUES ($1, lower($1), $2, $3)
       ON CONFLICT (email_key) DO NOTHING RETURNING id, email, name, role`,
      [email, name, passwordHash],
    );
    return rows[0] ?? null;
  }

  /** `emailKey` is the address in lower case. */
  async findByEmail(emailKey: string): Promise<{ user: User; passwordHash: string } | null> {
    const rows = await this.#db.query<User & { password_hash: string }>(
      'SELECT id, email, name, role, password_hash FROM users WHERE email_key = $1',
      [emailKey],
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
    await this.#db.query(
      `INSERT INTO users (email, email_key, name, password_hash, role) VALUES ($1, lower($1), $2, $3, 'admin')
       ON CONFLICT (email_key) DO UPDATE SET email = $1, name = $2, password_hash = $3, role = 'admin'`,
      [email, name, passwordHash],
    );
  }
}
