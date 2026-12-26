# Krikbuzz Live

A live cricket match centre. A demo match is always being played: one ball every 2.5 seconds, sent to every fan the moment it's bowled. If your phone loses signal, you get every ball you missed when it comes back.

Live: https://krikbuzz-live-production-2a0942db.up.railway.app

Built for the India AI Open, Round 2 (Full Stack Developer). [ARCHITECTURE.md](ARCHITECTURE.md) explains how it works and why.

## Feature status

| Part of the brief | Status |
| --- | --- |
| Every ball stored, with correct scores, overs and run rates | Done |
| Live feed over WebSockets, with missed balls replayed | Done |
| Scoreboard, ball-by-ball feed and scorecard on phones and laptops | Done |
| Sign-up, login and admin role | Done |
| Over predictions and leaderboard | Done |
| Fan chat with moderation | Done (AI moderation switches on with the AI service) |
| AI commentary and "Ask the match" | Done (the AI parts switch on with the AI service) |
| AI innings summary (good to have) | Done |
| Page: sign-in, predictions, leaderboard, chat, Ask (with voice), commentary under each ball | Done |
| Installs like an app and opens offline with the last scorecard (bonus) | Done |

## Run it

You need Node 24.9 or newer, and nothing else. Without a `DATABASE_URL` the project uses PGlite, which is Postgres running inside Node, and keeps its data in `.data/`. Only one server can use that folder at a time. `server/schema.sql` only creates tables that are missing, so after changing a table there, stop the server and delete `.data/` to start again with an empty database.

```bash
npm install
npm run build
npm start
```

Then open http://localhost:8080.

To change a setting, copy [.env.example](.env.example) to `.env` and edit it. `npm start` and `npm run dev` read that file.

**Test logins.** For a fan, sign up on the page: any email works, and nothing is sent to it. For an admin on your own computer, `.env.example` has a ready-made one: `admin@krikbuzz.example`, password `local-test-only`. The live site has a different admin password, which is not in this repository.

While changing code, run `npm run dev` for the server and `npm run dev:web` for the page. Both pick up changes as you save.

| Setting | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | none | A Postgres database. Required when `NODE_ENV` is `production`. |
| `PORT` | `8080` | Where the server listens |
| `AUTH_SECRET` | random | Signs sign-in tokens. At least 32 characters. Required in production, and the same on every server, or tokens made by one server fail on another. Without it, everyone is signed out when the server restarts. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | none | The admin account. It is created, or updated to match, every time the server starts. Nobody can sign up as an admin. |
| `ADMIN_NAME` | `Admin` | The admin's display name |
| `TRUST_PROXY` | `1` | How many proxies stand between visitors and the server (Railway has 2). It lets the limits per network see each visitor's real address; set too low, they see the host's proxy instead. |
| `GEMINI_API_KEY` | none | Turns the AI on, with Google's Gemini, which has a free plan. Without any AI key, everything still works: chat uses only our own rules, commentary and summaries are written by our code, and Ask answers the common questions. |
| `ANTHROPIC_API_KEY` | none | Turns the AI on with Claude instead, which is paid. If both keys are set, Gemini is used. |
| `AI_MODEL` | see [AI usage log](#ai-usage-log) | One AI model to use for every job, in place of the usual ones |
| `AI` | on | `off` turns the AI off even when a key is set |
| `PGSSLMODE` | none | `no-verify` encrypts the database connection without checking its certificate (see below) |
| `LOG_FORWARDED` | off | `on` logs, for each health check, what the host's proxies say about who sent it and the address the server takes from that. For finding the right `TRUST_PROXY` on a new host. |

To check a new key or model, `node scripts/checkAi.ts` gives the AI each of its jobs once (free with Gemini, a few cents with Claude) and prints what came back and whether our checks accept it.

With a key set, the server writes the commentary of every scripted ball ahead of time: about 1,150 lines, 20 to a request, one request every 10 seconds, so about 10 minutes, once. Every line is saved, and a restart carries on where it stopped. A line our checks refuse gets two more tries; after that the refusal is saved, and that ball keeps our plain line. To give refused balls another try, stop the server, delete their refusals with `DELETE FROM ai_texts WHERE value ? 'refused'`, and start it again. Saved lines are never checked again, so after changing the checks, or to have another model write them, delete every saved line and refusal in the same way with `DELETE FROM ai_texts WHERE key LIKE 'commentary:%'`. The innings summaries are saved too: `DELETE FROM ai_texts WHERE key LIKE 'summary:%'` clears them, and the AI is asked again as each innings ends.

On Gemini's free plan, Google may use what it is sent to improve its products. The site sends it chat messages and questions to Ask that our own code can't settle, without the fan's name or email, and the made-up match.

Hosted Postgres usually needs an encrypted connection, and the `pg` library checks the database's certificate fully, even for `sslmode=require`. Some hosts, such as Aiven, DigitalOcean and Supabase, sign it with their own certificate authority, and then the connection is refused. Either set `NODE_EXTRA_CA_CERTS` to the host's CA certificate file, so the check passes, or add `?sslmode=no-verify` to the URL, which encrypts without checking. While the database can't be reached, the server logs the error and tries again every 2 seconds.

## Put it online

The server runs on Railway's free plan, and the database on Supabase's free plan.

1. On Supabase, make a project in Southeast Asia (Singapore) and keep its database password. Under Connect, copy the **Session pooler** address (the direct address is IPv6 only) and put the password in it. A password with characters like `@` or `#` has to be written as `%40` or `%23` in the address, so a generated one of letters and numbers is easier.
2. On Railway, add this repository as a service by pasting its address, which works for a public repository without Railway's GitHub app. Railway builds the `Dockerfile`. In the service's settings, set the health check path to `/api/health`, so a new version takes over only once it answers, and generate a public domain. The free plan runs the server in US West and can't move it.
3. Add the variables `DATABASE_URL` (the address), `AUTH_SECRET` and `ADMIN_PASSWORD` (long random strings), `ADMIN_EMAIL`, `PGSSLMODE` (`no-verify`) and `TRUST_PROXY` (`2`). `GEMINI_API_KEY` is optional and turns the AI on; a free one comes from [Google AI Studio](https://aistudio.google.com/apikey). For a long random string: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

Railway doesn't watch a repository added without its app, so to deploy a new push, choose **Check for updates** under Source in the service's settings, then **Update**. The free plan includes $5 of use a month.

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
| `WS /ws?matchId=<id>&since=<seq>` | Every ball after `seq`, then each new one live. Leave out `since` for live balls only. Add `&extras=1` to also get the leaderboard (`"type": "leaderboard"`), chat (`"chat"`, `"chat-removed"`), commentary (`"commentary"`, with `lines: [{ seq, text, source }]`) and innings summaries (`"summary"`). On joining, such a page gets the current leaderboard, recent chat, every commentary line of the match so far and its summaries, after the balls it missed. Without `extras`, every message is a ball. |
| `POST /api/auth/signup` `{ email, password, name }` | `201 { "token", "user": { "id", "email", "name", "role" } }`. 400 if a field is wrong (the password needs 6 to 200 characters), 409 if the email already has an account in any mix of capitals. The email comes back as typed. Without a name, the start of the email is used. |
| `POST /api/auth/login` `{ email, password }` | `200 { "token", "user" }`, or 401 for a wrong email or password. After 10 wrong passwords in 15 minutes, that account gets 429 for a while, and so does a network after 50. |
| `GET /api/auth/me` | `{ "user": { "id", "name", "role" } }` for a valid token, otherwise 401 |
| `POST /api/matches/:id/simulate` `{ balls }` | Admins only: bowls `balls` balls now (1 to 60, default 1) and returns them as `{ "balls": [...] }`. 401 without a valid token, 403 for a fan. |
| `POST /api/matches/:id/predictions` `{ innings, over, bucket }` | `201 { "prediction": { "id", "loop", "innings", "over", "bucket", "status", "overRuns", "points", ... } }`. `bucket` is `0-5`, `6-10` or `11+`. 409 once the over has started (with `next`, the over you can predict now), and 409 for a second prediction for the same over. Needs a token. |
| `GET /api/matches/:id/predictions` | `{ "buckets", "next", "predictions", "points" }`: the over open for predictions, and, if you send a token, your newest 50 and your points from all of them |
| `GET /api/matches/:id/leaderboard?limit=` | `{ "leaderboard": [{ "rank", "userId", "name", "points", "predictions", "exact", "close" }], "me" }`, best first. Everyone who has predicted is on it, from their first prediction. `limit` defaults to 500. `me` is your row if you send a token. |
| `POST /api/matches/:id/chat` `{ text }` | `201 { "message": { "id", "matchId", "user": { "id", "name" }, "text", "createdAt" } }`. 400 for empty text or more than 280 characters, 429 after 5 messages in 10 seconds, 422 `{ "error", "category" }` when moderation blocks it. Needs a token. `message` works as another name for `text`. |
| `GET /api/matches/:id/chat?since=<id>` | `{ "messages": [...] }`: the newest 50 after message `since`, oldest first |
| `GET /api/matches/:id/summaries` | `{ "summaries": [{ "loop", "innings", "headline", "highlights", "source" }] }` for each finished innings of this match and the one before |
| `POST /api/matches/:id/ask` `{ question }` | `200 { "answer", "refused", "asOf": { "seq", "innings", "overs" } }`. No token needed. `refused` is true when the match data can't answer the question. `asOf` is the ball the answer is up to date with. 400 for an empty question or more than 300 characters, 429 after 30 questions a minute, or 10 a minute that need the AI. |

Send the token as `Authorization: Bearer <token>`. A token lasts 7 days. Every 429 says when to try again, in a `Retry-After` header and a `retryAfter` field, in seconds.

**Chat moderation.** Our own rules come first: swear words and abuse in English and Hinglish (including spellings like "fuuuck", "f*ck", "f.ck", "fück" or "you 1d10t", and words with invisible characters inside), insults aimed at someone ("you idiot"), threats, links, phone numbers and emails. They answer instantly and work without AI. Then the AI judges what is left. If it hasn't answered within 1.5 seconds, the message is shown, and taken down again (`"type": "chat-removed"`) if the AI then blocks it. Every message counts toward the limit, blocked or not. Criticising the cricket is fine; abuse aimed at people is not. The AI checks up to 100 new texts a day for each fan; past that, that fan's new texts get 429 for a while. Each network (an IPv4 address, or an IPv6 home network) gets 200 a day; past that, its texts are checked by our rules only, so nobody is refused because of what others on their network sent. So no single fan or network can use up the day's 350 AI checks. Someone with several accounts can still use up their own network's 200, and then their texts are checked by our rules only; several networks together could use up the 350, and then everyone's are, until the next day.

**Commentary.** Every ball gets one line, written from that ball's own facts: who bowled to whom, what happened, the score, and the chase. Most lines are written before their balls are bowled, 20 to a request. A ball whose line isn't ready is written about after it has gone to every fan, so a slow or broken AI can't hold up the feed. Before a line is used, our code checks it against the facts:

- Every number in it, in digits or as a word like "eleven" or "twenty-one", must be in the facts. "One", "four" and "six" count as numbers only before something counted, as in "four runs", "four more", "six to win" or "six an over": "what a one", "that one runs away" and "goes for six" aren't numbers. A six or a four as a shot isn't checked against the ball either, because "goes for a six" is true on a catch, so "a huge six" on a dot ball gets through.
- Every capitalised word inside a sentence must be in the facts, or its singular or plural must be, because that is how names are written. A word in capitals may also be a cricket shout, like "SIX" or "BOWLED HIM". The first word of a sentence, or of a clause after a colon or semicolon, may be capitalised anyway, so it is checked only in a comparison like "Dhoni-like", and not when it is an everyday word like "Laser-like".
- It must not mention milestones or records ("fifty", "record", "career"), a batter's own score ("out for 12", "fell for 12", "a duck"; "charges out for six" on a six is the shot) or counts of earlier balls ("his 2nd six", "another six", "back-to-back"). The one count allowed is the team's wicket the score shows: "their third wicket" or "the third wicket falls" at 85/3. "His third wicket", "Raj's third wicket" and "a third wicket for Raj" count the bowler's wickets, which the facts don't show, so they fail.

A line that fails, or that the AI can't write in 8 seconds, is replaced by a plain one our code writes (`"source": "plain"`). Every line is saved, and so is a refusal, so the AI isn't asked about that ball again. The scripts repeat, so once every ball is settled, commentary needs no more AI.

**Innings summaries.** When an innings ends, the AI writes a headline and three highlights from that innings' scorecard, with the same checks (it may say "fifty" only if someone made 50, and "dismissed for 44" only if a top batter was out for 44). Otherwise our code writes them. The page shows the summaries of the match being played, or of the last match until this one has one: the summary of the innings that ends a match arrives after the next match has started.

**Ask the match.** Common questions (the top scorer, the score, wickets, who is batting, the chase, who won the last match) are matched by patterns and answered without AI. For any other question, the AI only picks which kind of question it is, from a fixed list, and which player or team it names. Our code matches the name to the match's players and teams, in any capitals or by a part that fits only one of them ("Kochi", "Rana"), then writes the answer from the scorecard, so every number in an answer comes from the stored balls. A question that fits no kind, or names a player or team not in this match ("How many sixes has Virat Kohli hit?"), gets a fixed refusal, whatever kind of question it is.

**Voice and offline.** The Ask box also takes spoken questions, in browsers that can turn speech into text (Chrome, Edge, Safari). The browser may send the audio to its maker's speech service to do that. The page can be installed like an app and opens with no connection: a service worker (`web/public/sw.js`) keeps the page itself, and the page keeps its own copy of the match, saved every 10 seconds, which it shows with the time it was saved until the connection is back.

**Predictions.** `over` counts from 0, like the balls: over 0 is the first over. You can predict any over that hasn't started, of the match being played or the next one. An over locks the moment its first ball is sent to fans. After its last ball, each prediction gets 10 points for the right bucket and 3 for the bucket next to it, either side: if the over made 8 runs, both `0-5` and `11+` get 3. Runs include extras. An over that is never bowled, because the innings ended first, is marked `void` and scores nothing. The leaderboard adds up every playing of the match.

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
| `scripts/` | The load test and the AI check |

## AI usage log

**Building it.** This project is built with Claude Code (Claude Opus 5.5, and 5.6 for the Gemini connection and the setup files), which the contest allows. It has written the server (sign-up and roles, predictions, chat, the AI features), the page, the tests and these documents, following a plan I approved. AI review agents then tested the code for bugs, and the confirmed ones were fixed. Some of the tests came from those reviews.

**In the app.** Google's Gemini (in `server/ai/gemini.ts`) does four jobs, and in each one our code checks its answer before anyone sees it. The instructions it gets are in `server/ai/jobs.ts`. Chat moderation and Ask use `gemini-3.1-flash-lite`, which answers in about half a second, because a fan is waiting. Commentary and summaries use `gemini-3.5-flash-lite`. Each model has its own free limit of 500 requests a day, so commentary can't use up the chat's share. With a Claude key instead, `claude-opus-5-5` does the same jobs (`server/ai/claude.ts`).

- Chat moderation: whether a message that passed our own rules is abuse. Messages are blocked with 422.
- Commentary: one line per ball, from that ball's facts. Numbers, names and claims are checked against the facts.
- Ask the match: only which kind of question was asked, and which player or team. The answer is written by our code from the scorecard.
- Innings summaries: a headline and three highlights, checked like the commentary.

Every call has a time limit and a daily cap, and after three failures in a row the AI is left alone for a minute. Each feature has a fallback that needs no AI.
