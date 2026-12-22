import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

// scrypt is slow and memory-hungry on purpose: with these settings each password takes about
// 32 MiB and a few dozen milliseconds. A login barely notices, but someone who steals the
// database can only try a handful of guesses a second per CPU core, not billions.
// Node refuses to use more than 32 MiB unless maxmem says so.
const SETTINGS: ScryptOptions = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const HASH_BYTES = 32;

/**
 * What we store instead of the password: "scrypt$<salt>$<hash>". The salt is random for every
 * password, so two fans with the same password get different hashes, and a table of
 * pre-computed hashes of common passwords is no use.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, HASH_BYTES);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** Whether `password` is the one that `stored` was made from. */
export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [kind, salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await derive(password, Buffer.from(salt, 'base64'), expected.length);
  // Takes the same time however many bytes match, so timing the answer reveals nothing.
  return timingSafeEqual(actual, expected);
}

function derive(password: string, salt: Buffer, bytes: number): Promise<Buffer> {
  // This version runs on Node's thread pool, so the ball feed never waits for a password.
  return new Promise((resolve, reject) => {
    scrypt(password, salt, bytes, SETTINGS, (error, hash) => (error ? reject(error) : resolve(hash)));
  });
}
