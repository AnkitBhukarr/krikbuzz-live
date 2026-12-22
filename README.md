# Krikbuzz Live

A live cricket match centre. A demo match is always being played: one ball every 2.5 seconds, sent to every fan the moment it's bowled. If your phone loses signal, you get every ball you missed when it comes back.

Built for the India AI Open, Round 2 (Full Stack Developer). [ARCHITECTURE.md](ARCHITECTURE.md) explains how it works and why.

## Progress

| Part of the brief | Status |
| --- | --- |
| Every ball stored, with correct scores, overs and run rates | Done |
| Live feed over WebSockets, with missed balls replayed | Done |
| Scoreboard, ball-by-ball feed and scorecard on phones and laptops | Done |
| Sign-up, login and admin role | Next |
| Over predictions and leaderboard | To do |
| Fan chat with moderation | To do |
| AI commentary and "Ask the match" | To do |

## Run it

You need Node 24.9 or newer, and nothing else. Without a `DATABASE_URL` the project uses PGlite, which is Postgres running inside Node, and keeps its data in `.data/`. Only one server can use that folder at a time. `server/schema.sql` only creates tables that are missing, so after changing a table there, stop the server and delete `.data/` to start again with an empty database.

```bash
npm install
npm run build
npm start
```

Then open http://localhost:8080.

While changing code, run `npm run dev` for the server and `npm run dev:web` for the page. Both pick up changes as you save.

| Setting | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | none | A Postgres database. Required when `NODE_ENV` is `production`. |
| `PORT` | `8080` | Where the server listens |

Hosted Postgres usually needs an encrypted connection, and the `pg` library checks the database's certificate fully, even for `sslmode=require`. Some hosts, such as Aiven, DigitalOcean and Supabase, sign it with their own certificate authority, and then the connection is refused. Either set `NODE_EXTRA_CA_CERTS` to the host's CA certificate file, so the check passes, or add `?sslmode=no-verify` to the URL, which encrypts without checking. While the database can't be reached, the server logs the error and tries again every 2 seconds.

## Check it

```bash
npm test
npm run typecheck
npm run loadtest -- http://localhost:8080 50 30
```

The load test needs the server running. It connects 50 fans for 30 seconds and cuts off ten of them for 6 seconds. It fails if any fan misses a ball, gets one twice or stops getting balls, or if any ball reaches a fan more than a second after it was bowled. That uses the time on each ball, so the clocks of the server and the test machine have to agree, as they do when both are set from the internet. Give it the address of the live site to test that instead.

## API

| Request | Answer |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }`, or a 503 if the server hasn't sent out a ball for 15 seconds |
| `GET /api/matches` | `{ "matches": [...] }` |
| `GET /api/matches/:id` | `{ "match": { "id", "name", "previousResult", "balls" } }`: every ball of the match being played now, and who won the one before |
| `GET /api/matches/:id/balls?since=<seq>` | `{ "balls": [...] }`, every ball after `seq` |
| `WS /ws?matchId=<id>&since=<seq>` | Every ball after `seq`, then each new one live. Leave out `since` for live balls only. |

The server keeps the current match and the one before it, so the oldest ball you can get is the first ball of the previous match.

The demo match has the id `demo`. A ball looks like this:

```json
{
  "type": "ball",
  "matchId": "demo",
  "seq": 258,
  "loop": 1,
  "at": "2026-12-21T07:23:17.562Z",
  "innings": 1,
  "over": 2,
  "ball": 3,
  "battingTeam": "Kochi Kingfishers",
  "bowlingTeam": "Shimla Snowcaps",
  "striker": "Sandeep Menon",
  "nonStriker": "Vishnu Nair",
  "bowler": "Vivaan Chauhan",
  "batRuns": 4,
  "extras": 0,
  "extraType": null,
  "runs": 4,
  "isLegal": true,
  "wicket": null,
  "score": { "runs": 27, "wickets": 2, "legalBalls": 15, "overs": "2.3", "runRate": 10.8 },
  "target": null
}
```

- `seq` goes up by one with every ball and never starts again.
- `loop` counts how many times the demo match has been played, from 0.
- `over` counts from 0, the way cricket writes it: this ball is 2.3, the third ball of the third over.
- `score` is the innings total once this ball is counted. `runRate` is runs per over, to two decimal places.

## Where things are

| Folder | What's inside |
| --- | --- |
| `server/` | The simulator, the WebSocket hub, the API and the database code |
| `shared/` | The cricket rules, used by the server, the page and the tests |
| `web/` | The page, in React |
| `tests/` | Tests for the scoring, the API, replays, the simulator and the page's live feed |
| `scripts/` | The load test |

## Where AI was used

This project is built with Claude Code (Claude Opus 5.5), which the contest allows. So far it has written the server, the page, the tests and these documents, following a plan I approved. AI review agents then tested the live feed for bugs, and the confirmed ones were fixed. Some of the tests came from those reviews.
