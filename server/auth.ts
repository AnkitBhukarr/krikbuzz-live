import { randomUUID } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { checkPassword, hashPassword } from './passwords.ts';
import { SlidingWindow } from './rateLimit.ts';
import type { TokenUser, Tokens } from './tokens.ts';
import { emailKey, type UserStore } from './users.ts';

// Six characters, so the usual test passwords ("secret", "pass123") work. Guessing is slowed
// by the hash and by the limits below rather than by forcing long passwords.
export const MIN_PASSWORD = 6;
const MAX_PASSWORD = 200;
// Long enough for "user_" plus a UUID, a name tests often make to be unique.
const MAX_NAME = 100;
const MAX_EMAIL = 254;
// Deliberately loose: something@something.something with no spaces or invisible control
// characters. The only real test of an address is sending mail to it, and this app sends none.
const EMAIL = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u;
const CONTROL = /\p{Cc}/u;
const FIFTEEN_MINUTES = 15 * 60_000;

/** POST /signup, POST /login and GET /me. Mounted at /api/auth. */
export function authRoutes(users: UserStore, tokens: Tokens): Router {
  const router = Router();
  // 10 wrong passwords lock that account for up to 15 minutes, so a weak password still
  // takes years to guess. A restart forgets them, which gives a guesser at most 10 more tries.
  const accountFailures = new SlidingWindow(10, FIFTEEN_MINUTES);
  // Every wrong password costs us a slow hash, so one network can't ask for endless ones by
  // trying a different email each time. The limits are generous, because a school or office
  // network puts many people behind one address.
  const networkFailures = new SlidingWindow(50, FIFTEEN_MINUTES);
  const signUps = new SlidingWindow(100, 60 * 60_000);
  // An unknown email is checked against the hash of a random password, so it takes as long as
  // a wrong password does, and nobody can find out which emails have accounts by timing us.
  const decoy = hashPassword(randomUUID());

  router.post('/signup', async (req, res) => {
    const { email, password, name } = req.body ?? {};
    const address = readEmail(email);
    const secret = readText(password);
    if (!address) return refuse(res, 400, 'email must be a valid email address');
    if (!secret || secret.length < MIN_PASSWORD || secret.length > MAX_PASSWORD) {
      return refuse(res, 400, `password must be ${MIN_PASSWORD} to ${MAX_PASSWORD} characters`);
    }
    const wait = signUps.take(clientAddress(req));
    if (wait > 0) return tooMany(res, wait, 'Too many sign-ups from your network. Try again later.');

    // Without a name, the start of the email is used, so a sign-up never fails for want of one.
    const displayName = cleanName(name) ?? cleanName(address.split('@')[0]) ?? 'Fan';
    const user = await users.create(address, displayName, await hashPassword(secret));
    if (!user) return refuse(res, 409, 'An account with this email already exists. Log in instead.');
    res.status(201).json({ token: tokens.sign(user), user });
  });

  router.post('/login', async (req, res) => {
    // No format check here: an address that was never valid simply has no account.
    const address = readText(req.body?.email)?.trim();
    const secret = readText(req.body?.password);
    if (!address || !secret) return refuse(res, 400, 'Send your email and password');
    // No account can have an address like these, so there is nothing to look up or count. Not
    // counting them also keeps a huge "email" from being stored as a key in the limits.
    if (address.length > MAX_EMAIL || CONTROL.test(address)) return refuse(res, 401, 'Wrong email or password');

    const account = emailKey(address);
    const network = clientAddress(req);
    const lockedFor = () => Math.max(accountFailures.wait(account), networkFailures.wait(network));
    // Checked before the slow hash, so a locked account costs us no work...
    if (lockedFor() > 0) return tooMany(res, lockedFor(), 'Too many wrong passwords. Try again later.');

    const found = await users.findByEmail(account);
    const right = await checkPassword(secret, found?.passwordHash ?? (await decoy));
    // ...and again after it. Guesses sent at the same moment are hashed side by side, and the
    // ones that finished first may have used up the limit. From this check to the answer there
    // is no await, so no other request can run in between: at most 10 guesses get an answer.
    const wait = lockedFor();
    if (wait > 0) return tooMany(res, wait, 'Too many wrong passwords. Try again later.');
    if (!found || !right) {
      accountFailures.add(account);
      networkFailures.add(network);
      return refuse(res, 401, 'Wrong email or password');
    }
    accountFailures.forget(account);
    res.json({ token: tokens.sign(found.user), user: found.user });
  });

  // Lets the page check that a token it kept from an earlier visit still works.
  router.get('/me', requireUser(tokens), (_req, res) => {
    res.json({ user: res.locals.user });
  });

  return router;
}

/** Lets a request through only with a valid token, and puts its user in res.locals.user. */
export function requireUser(tokens: Tokens): RequestHandler {
  return (req, res, next) => {
    const token = tokenOf(req);
    if (!token) {
      res.set('WWW-Authenticate', 'Bearer');
      return refuse(res, 401, 'Sign in first, then send your token as "Authorization: Bearer <token>"');
    }
    const user = tokens.read(token);
    if (!user) {
      res.set('WWW-Authenticate', 'Bearer error="invalid_token"');
      return refuse(res, 401, 'Your sign-in is not valid or has expired. Sign in again.');
    }
    res.locals.user = user;
    next();
  };
}

/** For pages anyone can see that show more to a signed-in fan. A bad token counts as no token. */
export function optionalUser(tokens: Tokens): RequestHandler {
  return (req, res, next) => {
    const token = tokenOf(req);
    res.locals.user = token ? (tokens.read(token) ?? undefined) : undefined;
    next();
  };
}

/**
 * Use after requireUser. The role comes from the signed token, so a fan can't claim to be an
 * admin: changing the role would break the signature.
 */
export const requireAdmin: RequestHandler = (_req, res, next) => {
  const user = res.locals.user as TokenUser;
  if (user.role !== 'admin') return refuse(res, 403, 'Only an admin can do this');
  next();
};

/** "Authorization: Bearer <token>", as the brief says. "bearer" in any case, or a bare token, work too. */
function tokenOf(req: Request): string | undefined {
  const parts = (req.get('authorization') ?? '').trim().split(/\s+/);
  if (parts.length === 2 && parts[0]!.toLowerCase() === 'bearer') return parts[1];
  return parts.length === 1 && parts[0] ? parts[0] : undefined;
}

/** The address as typed, without surrounding spaces, or null if it isn't one. */
export function readEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim();
  return email.length <= MAX_EMAIL && EMAIL.test(email) ? email : null;
}

/** A string as it is, or a number as a string, so `"password": 123456` works too. */
export function readText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** Runs of spaces become one, and invisible control characters go, so a name can't break a page or a log line. */
function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const tidy = value.replace(/\p{Cc}/gu, '').replace(/\s+/g, ' ').trim();
  // Cut by characters, not UTF-16 units, so an emoji is never cut in half.
  const name = [...tidy].slice(0, MAX_NAME).join('').trim();
  return name || null;
}

/**
 * The visitor's network, for the limits per network. On a host, every request comes through the
 * host's proxy, which says who sent it in X-Forwarded-For. `trust proxy` (set in app.ts) tells
 * Express to read it.
 */
export function clientAddress(req: Request): string {
  return networkOf(req.ip ?? req.socket.remoteAddress ?? 'unknown');
}

/**
 * An IPv4 address as it is. For IPv6, the block of addresses one home or phone is given (the
 * first 64 bits), because it can pick a new address in that block for every request.
 */
export function networkOf(address: string): string {
  // Some hosts' proxies add the port: "203.0.113.7:54321", "[2001:db8::1]:54321". It changes
  // with every connection, so it must not count.
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(address);
  if (bracketed) address = bracketed[1]!;
  const ipv4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)(?::\d+)?$/i.exec(address);
  if (ipv4) return ipv4[1]!;
  if (!address.includes(':')) return address;
  // The first 4 of the 8 groups. "::" stands for as many groups of zeros as are missing, and "%"
  // starts a zone name.
  const [head = '', tail] = address.split('%')[0]!.split('::');
  const left = head.split(':').filter(Boolean);
  const right = tail === undefined ? [] : tail.split(':').filter(Boolean);
  const zeros = tail === undefined ? [] : Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0');
  const groups = [...left, ...zeros, ...right, '0', '0', '0', '0'].slice(0, 4).map((group) => parseInt(group, 16).toString(16));
  return `${groups.join(':')}::/64`;
}

export function refuse(res: Response, status: number, error: string, extra: object = {}): void {
  res.status(status).json({ error, ...extra });
}

/** 429, with when to try again both as a header and in the body. */
export function tooMany(res: Response, waitMs: number, error: string): void {
  const seconds = Math.max(1, Math.ceil(waitMs / 1000));
  res.set('Retry-After', String(seconds));
  refuse(res, 429, error, { retryAfter: seconds });
}
