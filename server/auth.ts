import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { checkPassword, hashPassword } from './passwords.ts';
import type { TokenUser, Tokens } from './tokens.ts';
import type { UserStore } from './users.ts';

export const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;
const MAX_NAME = 40;
// Deliberately loose: something@something.something with no spaces. The only real test of an
// address is sending mail to it, and this app sends no mail.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// After 10 wrong passwords for one account within 15 minutes, its logins are refused until the
// oldest of those is 15 minutes old. At that pace, guessing even a weak password takes years.
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

/** POST /signup, POST /login and GET /me. Mounted at /api/auth. */
export function authRoutes(users: UserStore, tokens: Tokens): Router {
  const router = Router();
  // For each email, when its recent wrong passwords were tried. A restart forgets them, which
  // gives a guesser at most 10 more tries.
  const failures = new Map<string, number[]>();
  // An unknown email is checked against the hash of a random password, so it takes as long as
  // a wrong password does, and nobody can find out which emails have accounts by timing us.
  const decoy = hashPassword(randomUUID());

  router.post('/signup', async (req, res) => {
    const { email, password, name } = req.body ?? {};
    const address = normaliseEmail(email);
    if (!address) return refuse(res, 400, 'email must be a valid email address');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
      return refuse(res, 400, `password must be ${MIN_PASSWORD} to ${MAX_PASSWORD} characters`);
    }
    // Without a name, the start of the email is used, so a sign-up never fails for want of one.
    const displayName = cleanName(name) ?? cleanName(address.split('@')[0]) ?? 'Fan';

    const user = await users.create(address, displayName, await hashPassword(password));
    if (!user) return refuse(res, 409, 'An account with this email already exists. Log in instead.');
    res.status(201).json({ token: tokens.sign(user), user });
  });

  router.post('/login', async (req, res) => {
    const { email, password } = req.body ?? {};
    const address = normaliseEmail(email);
    if (!address || typeof password !== 'string' || password === '') {
      return refuse(res, 400, 'Send your email and password');
    }

    const now = Date.now();
    const recent = (failures.get(address) ?? []).filter((time) => now - time < FAILURE_WINDOW_MS);
    if (recent.length >= MAX_FAILURES) {
      res.set('Retry-After', String(Math.ceil((recent[0]! + FAILURE_WINDOW_MS - now) / 1000)));
      return refuse(res, 429, 'Too many wrong passwords for this account. Try again later.');
    }

    const found = await users.findByEmail(address);
    const right = await checkPassword(password, found?.passwordHash ?? (await decoy));
    if (!found || !right) {
      // A crude cap, so someone trying millions of made-up emails can't fill the memory.
      if (failures.size > 10_000) failures.clear();
      failures.set(address, [...recent, now]);
      return refuse(res, 401, 'Wrong email or password');
    }
    failures.delete(address);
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
    // "Authorization: Bearer <token>", as the brief says. A bare token is accepted too:
    // it is checked just the same.
    const parts = (req.get('authorization') ?? '').trim().split(/\s+/);
    const token = parts.length === 2 && parts[0]!.toLowerCase() === 'bearer' ? parts[1] : parts.length === 1 ? parts[0] : '';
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

/**
 * Use after requireUser. The role comes from the signed token, so a fan can't claim to be an
 * admin: changing the role would break the signature.
 */
export const requireAdmin: RequestHandler = (_req, res, next) => {
  const user = res.locals.user as TokenUser;
  if (user.role !== 'admin') return refuse(res, 403, 'Only an admin can do this');
  next();
};

/** The address in lower case without surrounding spaces, or null if it isn't one. */
export function normaliseEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

/** Runs of spaces become one, and invisible control characters go, so a name can't break a page or a log line. */
function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const tidy = value.replace(/\p{Cc}/gu, '').replace(/\s+/g, ' ').trim();
  // Cut by characters, not UTF-16 units, so an emoji is never cut in half.
  const name = [...tidy].slice(0, MAX_NAME).join('').trim();
  return name || null;
}

export function refuse(res: Response, status: number, error: string): void {
  res.status(status).json({ error });
}
