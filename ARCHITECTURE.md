# Architecture

One Node process does everything: it bowls the balls, saves them, sends them to fans and serves the web page. Postgres holds the balls of the current match and the one before it. The process keeps the same balls in memory, so fans never wait for the database.

```mermaid
flowchart LR
  S["Simulator<br/>a ball every 2.5 s"] -->|"1. save"| DB[(Postgres)]
  S -->|"2. remember"| M["Recent balls<br/>in memory"]
  S -->|"3. publish"| H["WebSocket hub"]
  H -->|"every ball"| F["Fans' browsers"]
  F -->|"I'm back, last seq was 254"| H
  M -->|"missed balls"| H
```

## The life of a ball

1. Every 2.5 seconds the simulator (`server/simulator.ts`) works out the next delivery from the match script and gives it a `seq`. That number goes up by one with every ball and never starts again.
2. It saves the ball to Postgres.
3. Only then does it add the ball to the match in memory (`server/liveMatch.ts`) and hand it to the hub (`server/hub.ts`), which sends it to everyone watching.

Saving first is deliberate. If the save fails, nobody has seen the ball, so the simulator tries again a quarter of a second later. The other way round, fans could see a ball the server has no record of, and a fan who reconnected would never get it again. A save that takes more than a second counts as failed, because it is almost certainly stuck on a dead connection, and the next try gets a new one.

## How a returning fan gets every missed ball

The browser remembers the `seq` of the last ball it has. When it comes back, it connects to `/ws?matchId=demo&since=<that seq>`, and the hub (`#join` in `server/hub.ts`) does two things:

1. It sends every ball after `since`, oldest first, from memory.
2. It adds the fan to the list of people who get each new ball.

Nothing between those two steps waits for anything, and Node runs one piece of JavaScript at a time. So no ball can be bowled in between, and the fan can't miss one or get one twice. If the missed balls came from the database instead, the hub would have to wait for the answer, and a ball bowled during that wait would need extra code to catch.

The hub writes the whole replay to the network in one go. When 50 fans joined at once, each asking for the full history of about 455 balls, all 50 were in within 0.4 seconds, and a fan who was already watching still got every ball within 5 ms of it being bowled.

The browser does its part in `web/src/liveFeed.ts`:

- It ignores a ball it already has. If it sees a gap, which only happens after being away longer than the server keeps balls, it loads the match again.
- It says "Live" only once a ball has come through. An open connection alone doesn't prove the match is moving.
- If nothing arrives for 8 seconds, it treats the connection as dead, loads the current match again and carries on from there. Phones often keep a connection looking open after the signal has gone.
- It tries again straight away when the signal comes back or the fan returns to the tab. Otherwise it waits longer after each failure, with some randomness, so fans don't all come back at the same instant.
- If WebSockets keep failing, as on some office and school networks, it loads the match every few seconds instead, so the score still moves.

## Scores

Each ball stores what happened (runs off the bat, extras, any wicket) and the score after it: runs, wickets, legal balls, the overs as cricket writes them ("4.3") and the run rate. Wides and no-balls add runs but don't count as one of the six balls, so they don't move the over on. The run rate is runs per over worked out from legal balls, because "4.3" overs is 27 balls, or four and a half overs.

`shared/cricket.ts` builds the scorecard by adding up the deliveries. It never reads the stored score, so the tests can compare the two after every ball of every match.

## Why the demo match is scripted

`server/matchScript.ts` makes five full matches from fixed random seeds, and the simulator plays them in turn forever. This gives us two things:

- The next ball is worked out from the balls saved so far, so a restarted server carries on from the exact next one.
- AI commentary can be written once for each scripted ball and reused. There are about 35,000 balls a day, which is too many to send to an AI model one by one.

The cost is that all five matches repeat every 48 minutes, so someone who watched long enough could learn what comes next. That will matter once predictions earn points.

If a new version of the code changes a script, the balls already saved for the current match won't agree with it. The simulator sees that the score is different and starts the next match, instead of finishing this one with wrong totals. During the deploy itself, though, the old and new servers would each disagree with the other's balls, and nearly every ball would start a new match until the old server stopped. So once the site is live, a change to the scripts should go out with the old server stopped first.

## Database

- `matches` has one row per match.
- `balls` has one row per delivery. Its primary key is the match and the `seq`, so one match can never have two different balls with the same number.

That key also covers deploys, when the old and new servers run side by side until the host stops the old one. Both try to save the next ball, one wins, and the other reads the winner's ball and sends that to its own fans. Both count the time to the next ball from when the last one was bowled, so they stay in step: with two servers on one database, their fans got the same balls at most 2 ms apart. A fan who moves from one server to the other isn't sent a ball twice, because the hub skips anything at or before the `since` they joined with.

The current match and the one before it are kept, in Postgres and in memory. That is at most about 500 balls, or 200 KB. A fan who has been away longer gets the current match from the start.

`server/schema.sql` runs every time the server starts. It creates the tables if they are missing and never changes one that exists, so changing a table in a database that is already in use needs an `ALTER TABLE`.

If Postgres can't be reached when the server starts, the server waits and tries every 2 seconds, because hosts stop restarting a server that keeps quitting. If it goes away while the server is running, the match pauses and carries on when the database is back. Meanwhile each fan's page notices the silence after 8 seconds and loads the match again from memory, about every 10 seconds. After 15 seconds without a ball the health check fails too, so the host may restart the server, which then waits for the database like any new one.

With a `DATABASE_URL` the server uses normal Postgres. Without one it uses PGlite, which is Postgres compiled to run inside Node, so the tests and a new laptop need no setup. The SQL is the same for both.

## Sign-in and roles

- **Passwords** are never stored. We keep a scrypt hash with a random salt (`server/passwords.ts`). scrypt is slow and needs 32 MiB per try on purpose, so a stolen database is very slow to crack. It runs on Node's thread pool, so the ball feed never waits for it.
- **Tokens** are JWTs signed with HMAC-SHA256 and the server's `AUTH_SECRET` (`server/tokens.ts`). The token carries the user's id, name and role, and the signature stops anyone changing them. Checking a token needs no database, so every server can check tokens by itself. The cost: a token can't be withdrawn before it expires after 7 days.
- **Roles** are checked on the server, from the signed token: `requireUser` turns away requests without a valid token (401), and `requireAdmin` turns away fans (403). Sign-up only ever makes fans. The one admin account comes from the `ADMIN_EMAIL` and `ADMIN_PASSWORD` settings when the server starts.
- **Guessing** is slowed in three ways: the hash is slow, 10 wrong passwords lock that account for up to 15 minutes, and an unknown email is checked against a decoy hash so it takes as long as a wrong password. Nobody can learn which emails have accounts by timing the answers.
- **Admins bowling balls**: `POST /api/matches/:id/simulate` bowls balls straight away. It goes through the same code as the timer, one bowling at a time, so the two can never take the same seq. The timer then waits a full interval after the admin's last ball. It can only add balls, so the demo match stays live whatever an admin does.

## What breaks first at 100,000 fans

**Sending each ball.** One process sends each ball to its fans one after another. On a laptop, 2,000 fans all had each ball within 0.23 seconds of it being bowled, and that time grows with the number of fans. So one process should meet the one-second target up to somewhere near 8,000 fans. At 100,000 it would still be sending one ball when the next was due, and that many open connections need several gigabytes of memory. The fix is several hub processes behind the load balancer, each looking after a share of the fans. One simulator bowls, and Redis passes every ball to all the hubs, which is G1 in the brief.

**Everyone reconnecting at once.** After a deploy, every page tries again within half a second: the first wait is picked at random between 0.25 and 0.5 seconds. On a laptop, letting a fan back in with a few missed balls costs the server about 1 ms of work, a full replay about 4 ms, and a fresh page load (`GET /api/matches/demo`, 100 KB, or 6 KB compressed) about 4 ms. All of it comes from memory, so none of it touches the database. But with 10,000 fans on one process that is around 10 seconds of work arriving at once, and live balls wait behind it. Several hubs share the work. Caching the page load for the 2.5 seconds between balls would also help.

**A database outage.** A page can't tell a paused match from a dead connection, so during an outage each one reloads the match about every 10 seconds. That comes from memory, but with 10,000 fans on one process it is 1,000 page loads and new connections a second, about 5 seconds of work every second, which is more than one process can do. The fix is a short "still here, match paused" message from the server every few seconds, so a page only reloads when its connection really is dead.

**Not the database.** Fans never read from Postgres. It gets one write every 2.5 seconds, however many fans there are.

## Other choices

- **No innings break.** The brief asks for a ball at least every 3 seconds, so the next innings and the next match start straight away.
- **The page and the API share one server.** There is one thing to deploy and no cross-site setup. The host has to keep it running all the time, because a server that sleeps stops the match.
- **One request loads the page.** `GET /api/matches/demo` returns the balls of the current match and who won the last one, so the two always agree.
- **The health check watches the match.** `/api/health` fails if this server hasn't sent out a ball for 15 seconds, so the host can restart a server that is running but stuck.
