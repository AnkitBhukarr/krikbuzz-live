import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { networkOf } from '../server/auth.ts';
import { checkPassword, hashPassword } from '../server/passwords.ts';
import { Tokens } from '../server/tokens.ts';
import { UserStore } from '../server/users.ts';
import { ADMIN, adminToken, assertNoGaps, db, get, launch, post, signUp, until, watch } from './helpers.ts';

const newEmail = () => `${randomUUID()}@example.com`;
const PASSWORD = 'a-good-password';

test('signing up returns a token and the new fan, never the password', async (t) => {
  const server = await launch(t, 60_000);
  const email = newEmail();
  const { status, body } = await post(server, '/api/auth/signup', { email: ` ${email.toUpperCase()} `, password: PASSWORD, name: '  Asha   Rao ' });

  assert.equal(status, 201);
  assert.equal(typeof body.token, 'string');
  assert.deepEqual(Object.keys(body.user).sort(), ['email', 'id', 'name', 'role']);
  assert.equal(body.user.email, email.toUpperCase(), 'the email comes back as typed, without the spaces');
  assert.equal(body.user.name, 'Asha Rao');
  assert.equal(body.user.role, 'fan');
  assert.deepEqual(await get(server, '/api/auth/me', body.token), {
    status: 200,
    body: { user: { id: body.user.id, name: 'Asha Rao', role: 'fan' } },
  });
});

test('a sign-up without a name uses the start of the email', async (t) => {
  const server = await launch(t, 60_000);
  const { status, body } = await post(server, '/api/auth/signup', { email: 'ravi.kumar@example.com', password: PASSWORD });
  assert.equal(status, 201);
  assert.equal(body.user.name, 'ravi.kumar');
});

test('logging in needs the right password, and an unknown email gets the same answer', async (t) => {
  const server = await launch(t, 60_000);
  const email = newEmail();
  const { body: fan } = await post(server, '/api/auth/signup', { email, password: PASSWORD, name: 'Asha' });

  const right = await post(server, '/api/auth/login', { email: email.toUpperCase(), password: PASSWORD });
  assert.equal(right.status, 200);
  assert.deepEqual(right.body.user, fan.user);
  assert.equal((await get(server, '/api/auth/me', right.body.token)).status, 200);

  const wrong = await post(server, '/api/auth/login', { email, password: 'not-the-password' });
  const unknown = await post(server, '/api/auth/login', { email: newEmail(), password: PASSWORD });
  assert.deepEqual([wrong.status, wrong.body], [401, { error: 'Wrong email or password' }]);
  assert.deepEqual([unknown.status, unknown.body], [401, { error: 'Wrong email or password' }]);
});

test('one email can only sign up once, whatever its capitals', async (t) => {
  const server = await launch(t, 60_000);
  const email = newEmail();
  assert.equal((await post(server, '/api/auth/signup', { email, password: PASSWORD, name: 'A' })).status, 201);
  const again = await post(server, '/api/auth/signup', { email: email.toUpperCase(), password: PASSWORD, name: 'B' });
  assert.equal(again.status, 409);

  // Two at the same moment: the database decides, and exactly one wins.
  const both = await Promise.all([1, 2].map(() => post(server, '/api/auth/signup', { email: 'twins@example.com', password: PASSWORD })));
  assert.deepEqual(both.map((answer) => answer.status).sort(), [201, 409]);
});

test('bad sign-ups and logins are refused with 400 and a reason', async (t) => {
  const server = await launch(t, 60_000);
  const bad = [
    {},
    { email: 'not-an-email', password: PASSWORD, name: 'A' },
    { email: newEmail(), password: 'short', name: 'A' },
    { email: newEmail(), password: 12345, name: 'A' },
    { email: newEmail(), password: true, name: 'A' },
    { email: 42, password: PASSWORD },
  ];
  for (const body of bad) {
    const answer = await post(server, '/api/auth/signup', body);
    assert.equal(answer.status, 400, JSON.stringify(body));
    assert.equal(typeof answer.body.error, 'string');
  }
  assert.equal((await post(server, '/api/auth/login', { email: newEmail() })).status, 400);

  const notJson = await fetch(`http://localhost:${server.port}/api/auth/signup`, { method: 'POST', body: '{"email": oops' });
  assert.deepEqual([notJson.status, await notJson.json()], [400, { error: 'The request body must be JSON' }]);
});

test('a JSON body sent without a JSON content type is still read', async (t) => {
  const server = await launch(t, 60_000);
  const response = await fetch(`http://localhost:${server.port}/api/auth/signup`, {
    method: 'POST',
    body: JSON.stringify({ email: newEmail(), password: PASSWORD, name: 'Plain' }),
  });
  assert.equal(response.status, 201);
});

test('requests that need a sign-in say so with 401', async (t) => {
  const server = await launch(t, 60_000);
  const { token } = await signUp(server);

  const none = await fetch(`http://localhost:${server.port}/api/auth/me`);
  assert.equal(none.status, 401);
  assert.equal(none.headers.get('www-authenticate'), 'Bearer');
  assert.equal((await get(server, '/api/auth/me', 'nonsense')).status, 401);
  assert.equal((await get(server, '/api/auth/me', `${token}x`)).status, 401);

  // "bearer" in any case, and a bare token, both work.
  const lower = await fetch(`http://localhost:${server.port}/api/auth/me`, { headers: { Authorization: `bearer ${token}` } });
  const bare = await fetch(`http://localhost:${server.port}/api/auth/me`, { headers: { Authorization: token } });
  assert.deepEqual([lower.status, bare.status], [200, 200]);
});

test('ten wrong passwords lock that account for a while, not other accounts', async (t) => {
  const server = await launch(t, 60_000);
  const email = newEmail();
  const other = newEmail();
  await post(server, '/api/auth/signup', { email, password: PASSWORD, name: 'A' });
  await post(server, '/api/auth/signup', { email: other, password: PASSWORD, name: 'B' });

  for (let i = 0; i < 10; i += 1) {
    assert.equal((await post(server, '/api/auth/login', { email, password: `wrong-${i}` })).status, 401);
  }
  const locked = await post(server, '/api/auth/login', { email, password: PASSWORD });
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) > 0);
  assert.equal((await post(server, '/api/auth/login', { email: other, password: PASSWORD })).status, 200);
});

test('tokens cannot be forged, changed, or used after they expire', () => {
  const tokens = new Tokens('the-secret');
  const fan = { id: 7, name: 'Asha', role: 'fan' as const };
  const token = tokens.sign(fan);
  assert.deepEqual(tokens.read(token), fan);

  const [header, payload, signature] = token.split('.') as [string, string, string];
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());

  assert.equal(new Tokens('another-secret').read(token), null, 'signed with another secret');
  assert.equal(tokens.read(`${header}.${encode({ ...claims, role: 'admin' })}.${signature}`), null, 'promoted to admin');
  assert.equal(tokens.read(`${encode({ alg: 'none', typ: 'JWT' })}.${payload}.`), null, 'algorithm "none"');
  assert.equal(tokens.read(tokens.sign(fan, Date.now() - 8 * 24 * 60 * 60_000)), null, 'expired a day ago');
  for (const junk of ['', '...', 'a.b.c', `${token}.extra`, header]) assert.equal(tokens.read(junk), null, junk);
});

test('passwords are stored as salted hashes', async () => {
  const first = await hashPassword(PASSWORD);
  const second = await hashPassword(PASSWORD);
  assert.notEqual(first, second, 'a new salt each time');
  assert.ok(!first.includes(PASSWORD));
  assert.equal(await checkPassword(PASSWORD, first), true);
  assert.equal(await checkPassword('a-bad-password', first), false);
  assert.equal(await checkPassword(PASSWORD, 'not-a-hash'), false);
});

test('only an admin can bowl balls on demand, and fans get them like any other', async (t) => {
  const server = await launch(t, 60_000); // the timer bowls the first ball, then nothing for a minute
  const fan = await signUp(server);
  const admin = await adminToken(server);
  const watcher = await watch(t, server, '&since=0');
  await until(() => watcher.balls.length === 1, 'the first ball');

  assert.equal((await post(server, '/api/matches/demo/simulate', {})).status, 401);
  assert.equal((await post(server, '/api/matches/demo/simulate', {}, fan.token)).status, 403);

  const { status, body } = await post(server, '/api/matches/demo/simulate', { balls: 6 }, admin);
  assert.equal(status, 200);
  assert.deepEqual(body.balls.map((ball: { seq: number }) => ball.seq), [2, 3, 4, 5, 6, 7]);
  await until(() => watcher.balls.length === 7, 'the six balls');
  assertNoGaps(watcher.balls, 1);

  assert.equal((await post(server, '/api/matches/demo/simulate', {}, admin)).body.balls.length, 1, 'one ball by default');
  assert.equal((await post(server, '/api/matches/demo/simulate', { balls: 0 }, admin)).status, 400);
  assert.equal((await post(server, '/api/matches/demo/simulate', { balls: 61 }, admin)).status, 400);
  assert.equal((await post(server, '/api/matches/nope/simulate', {}, admin)).status, 404);
});

test('the admin account comes from the server settings, and nobody can sign up as admin', async (t) => {
  const server = await launch(t, 60_000);
  const login = await post(server, '/api/auth/login', ADMIN);
  assert.equal(login.body.user.role, 'admin');
  assert.equal((await post(server, '/api/auth/signup', { ...ADMIN, name: 'Me' })).status, 409);
  const sneaky = await post(server, '/api/auth/signup', { email: newEmail(), password: PASSWORD, name: 'X', role: 'admin' });
  assert.equal(sneaky.body.user.role, 'fan');
});

test('a password can be sent as a number, and six characters are enough', async (t) => {
  const server = await launch(t, 60_000);
  const email = newEmail();
  assert.equal((await post(server, '/api/auth/signup', { email, password: 123456 })).status, 201);
  assert.equal((await post(server, '/api/auth/login', { email, password: '123456' })).status, 200);
  assert.equal((await post(server, '/api/auth/signup', { email: newEmail(), password: 'secret' })).status, 201);
});

test('logging in with something that is not an email is just a wrong login', async (t) => {
  const server = await launch(t, 60_000);
  const answer = await post(server, '/api/auth/login', { email: 'admin', password: 'whatever' });
  assert.deepEqual([answer.status, answer.body], [401, { error: 'Wrong email or password' }]);
});

test('one network gets 50 wrong passwords in 15 minutes, whatever emails it tries', async (t) => {
  const server = await launch(t, 60_000);
  const from = (ip: string) => ({ 'Content-Type': 'application/json', 'X-Forwarded-For': ip });
  const login = (ip: string, email: string) =>
    fetch(`http://localhost:${server.port}/api/auth/login`, {
      method: 'POST',
      headers: from(ip),
      body: JSON.stringify({ email, password: 'not-it' }),
    });

  // Sent all at once, so every one is being checked before any has failed.
  const tries = await Promise.all(Array.from({ length: 60 }, () => login('203.0.113.7', newEmail())));
  assert.deepEqual(countStatuses(tries), { 401: 50, 429: 10 });
  const blocked = await login('203.0.113.7', newEmail());
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.equal((await blocked.json()).retryAfter > 0, true);
  // Another network is not affected.
  assert.equal((await login('198.51.100.9', newEmail())).status, 401);
});

/** How many answers had each status, such as { 401: 10, 429: 30 }. */
function countStatuses(answers: { status: number }[]): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const { status } of answers) counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}

test('wrong passwords sent all at once still get only 10 answers, and right ones all get in', async (t) => {
  const server = await launch(t, 60_000);
  const email = newEmail();
  const other = newEmail();
  await post(server, '/api/auth/signup', { email, password: PASSWORD });
  await post(server, '/api/auth/signup', { email: other, password: PASSWORD });

  const guesses = await Promise.all(
    Array.from({ length: 40 }, (_, i) => post(server, '/api/auth/login', { email, password: `guess-${i}` })),
  );
  assert.deepEqual(countStatuses(guesses), { 401: 10, 429: 30 });
  // Now even the right password has to wait.
  assert.equal((await post(server, '/api/auth/login', { email, password: PASSWORD })).status, 429);

  // Many logins at once with the right password, such as a test starting 20 clients, all work.
  const logins = await Promise.all(Array.from({ length: 20 }, () => post(server, '/api/auth/login', { email: other, password: PASSWORD })));
  assert.deepEqual(countStatuses(logins), { 200: 20 });
});

test('an email no account can have is a wrong login, not a crash', async (t) => {
  const server = await launch(t, 60_000);
  for (const email of [`${'a'.repeat(300)}@example.com`, 'a\u0000b@example.com', '\u0000']) {
    const answer = await post(server, '/api/auth/login', { email, password: PASSWORD });
    assert.deepEqual([answer.status, answer.body], [401, { error: 'Wrong email or password' }]);
  }
  const signup = await post(server, '/api/auth/signup', { email: 'a\u0000b@example.com', password: PASSWORD });
  assert.equal(signup.status, 400);
});

test('emails with capitals in any alphabet can log in after signing up', async (t) => {
  const server = await launch(t, 60_000);
  // Postgres and JavaScript lower-case the final sigma and the dotted capital I differently.
  for (const email of ['ΟΔΥΣ@example.com', 'İLKER@example.com', 'ÄSHA@example.com']) {
    assert.equal((await post(server, '/api/auth/signup', { email, password: PASSWORD })).status, 201, email);
    const login = await post(server, '/api/auth/login', { email, password: PASSWORD });
    assert.equal(login.status, 200, email);
    assert.equal(login.body.user.email, email, 'the email comes back as typed');
  }
});

test('when the admin email setting changes, the old admin becomes a fan', async () => {
  const users = new UserStore(db);
  const hash = await hashPassword('old-admin-password');
  await users.saveAdmin('old-admin@example.com', 'Admin', hash);
  await users.saveAdmin('new-admin@example.com', 'Admin', hash);
  assert.equal((await users.findByEmail('old-admin@example.com'))?.user.role, 'fan');
  assert.equal((await users.findByEmail('new-admin@example.com'))?.user.role, 'admin');
  // Starting again with the same setting changes nothing.
  await users.saveAdmin('new-admin@example.com', 'Admin', hash);
  assert.equal((await users.findByEmail('new-admin@example.com'))?.user.role, 'admin');
});

test('names are kept whole up to 100 characters', async (t) => {
  const server = await launch(t, 60_000);
  const unique = `user_${randomUUID()}`;
  assert.equal((await post(server, '/api/auth/signup', { email: newEmail(), password: PASSWORD, name: unique })).body.user.name, unique);
  const long = await post(server, '/api/auth/signup', { email: newEmail(), password: PASSWORD, name: 'x'.repeat(150) });
  assert.equal(long.body.user.name, 'x'.repeat(100));
});

test('limits per network count a whole IPv6 home network as one', () => {
  assert.equal(networkOf('203.0.113.7'), '203.0.113.7');
  assert.equal(networkOf('::ffff:203.0.113.7'), '203.0.113.7', 'IPv4, as Node can write it');
  // A home or phone gets a block of 2^64 addresses and can use a new one for every request.
  assert.equal(networkOf('2001:db8:85a3:1:abcd:1:2:3'), '2001:db8:85a3:1::/64');
  assert.equal(networkOf('2001:0db8:85a3:0001::9'), '2001:db8:85a3:1::/64');
  assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(networkOf('fe80::1%eth0'), 'fe80:0:0:0::/64');
  assert.equal(networkOf('2a0b::1234:1:0:0:1'), '2a0b:0:0:1234::/64', '"::" can stand for zeros inside the first 64 bits');
  assert.equal(networkOf('2a0b:0:0:1234::1'), '2a0b:0:0:1234::/64');
  // Some hosts' proxies add the port, which changes with every connection.
  assert.equal(networkOf('203.0.113.7:54321'), '203.0.113.7');
  assert.equal(networkOf('[2001:db8::1]:443'), '2001:db8:0:0::/64');
});
