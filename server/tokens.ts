import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Role } from './users.ts';

/** What a token says about the person holding it. */
export interface TokenUser {
  id: number;
  name: string;
  role: Role;
}

/** How long a sign-in lasts. */
const LIFETIME_SECONDS = 7 * 24 * 60 * 60;
const HEADER = toBase64url({ alg: 'HS256', typ: 'JWT' });

/**
 * Sign-in tokens in the standard JWT format: header.payload.signature, each part base64url.
 *
 * The signature is an HMAC-SHA256 of the first two parts, made with a secret only the server
 * knows. Changing one character of the payload, say "fan" to "admin", breaks the signature.
 * Checking a token needs no database, so any number of servers can check tokens on their own,
 * as long as they share the secret.
 */
export class Tokens {
  readonly #secret: string;

  constructor(secret: string) {
    this.#secret = secret;
  }

  sign(user: TokenUser, now = Date.now()): string {
    const issuedAt = Math.floor(now / 1000);
    const payload = toBase64url({
      sub: String(user.id),
      name: user.name,
      role: user.role,
      iat: issuedAt,
      exp: issuedAt + LIFETIME_SECONDS,
    });
    return `${HEADER}.${payload}.${this.#signature(`${HEADER}.${payload}`)}`;
  }

  /** Who a token was made for, or null if it is malformed, forged or expired. */
  read(token: string, now = Date.now()): TokenUser | null {
    const [header, payload, signature, ...rest] = token.split('.');
    // Only our own header is accepted, so a token can't ask for a weaker algorithm, such as "none".
    if (header !== HEADER || payload === undefined || signature === undefined || rest.length > 0) return null;

    const expected = Buffer.from(this.#signature(`${header}.${payload}`));
    const given = Buffer.from(signature);
    // timingSafeEqual takes the same time wherever the first wrong character is, so nobody can
    // find the right signature one character at a time by timing our answers.
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

    // The signature is right, so we made this payload. These checks are only a safety net.
    const claims = parseJson(payload);
    const id = Number(claims?.sub);
    const name = claims?.name;
    const role = claims?.role;
    const expires = claims?.exp;
    if (!Number.isSafeInteger(id) || typeof name !== 'string' || (role !== 'fan' && role !== 'admin')) return null;
    if (typeof expires !== 'number' || expires * 1000 <= now) return null;
    return { id, name, role };
  }

  #signature(data: string): string {
    return createHmac('sha256', this.#secret).update(data).digest('base64url');
  }
}

function toBase64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function parseJson(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
