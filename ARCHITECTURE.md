# Architecture

One Node process does everything: it bowls the balls, saves them, sends them to fans and serves the web page. Predictions, chat and the AI features run in the same process, beside the feed and never in front of it. Postgres holds the balls of the current match and the one before it, and everything fans make: accounts, predictions, chat, and the AI's saved lines. The process keeps the balls in memory, so fans never wait for the database to see the match.

```mermaid
flowchart LR
  S["Simulator<br/>a ball every 2.5 s"] -->|"1. save"| DB[(Postgres)]
  S -->|"2. remember"| M["Recent balls<br/>in memory"]
  S -->|"3. publish"| H["WebSocket hub"]
  H -->|"every ball"| F["Fans' browsers"]
  F -->|"I'm back, last seq was 254"| H
  M -->|"missed balls"| H
  S -->|"4. after the ball is sent"| X["Follow-up work<br/>scoring, commentary, summaries"]
  X -->|"extras"| H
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
- AI commentary can be written once for each scripted ball, before it is bowled, and reused. There are about 35,000 balls a day, which is too many to send to an AI model one by one.

The cost is that all five matches repeat every 48 minutes, so someone who watched long enough, or read the scripts in this repository, could predict every over. The leaderboard has no prizes, so that trade-off is accepted.

If a new version of the code changes a script, the balls already saved for the current match won't agree with it. The simulator sees that the score is different and starts the next match, instead of finishing this one with wrong totals. During the deploy itself, though, the old and new servers would each disagree with the other's balls, and nearly every ball would start a new match until the old server stopped. So once the site is live, a change to the scripts should go out with the old server stopped first.

## Database

- `matches` has one row per match.
- `balls` has one row per delivery. Its primary key is the match and the `seq`, so one match can never have two different balls with the same number.
- `users`, `predictions` and `chat_messages` hold what fans make. `predictions` has a unique key per fan per over, and a check that a scored prediction has its points and a pending one doesn't.
- `ai_texts` keeps the AI's commentary lines and summaries, so each is paid for once. When our checks refuse a commentary line, it keeps the refusal instead, so that ball isn't sent to the AI again.

That key also covers deploys, when the old and new servers run side by side until the host stops the old one. Both try to save the next ball, one wins, and the other reads the winner's ball and sends that to its own fans. Both count the time to the next ball from when the last one was bowled, so they stay in step: with two servers on one database, their fans got the same balls at most 2 ms apart. A fan who moves from one server to the other isn't sent a ball twice, because the hub skips anything at or before the `since` they joined with.

The current match and the one before it are kept, in Postgres and in memory. That is at most about 500 balls, or 200 KB. A fan who has been away longer gets the current match from the start.

`server/schema.sql` runs every time the server starts. It creates the tables if they are missing and never changes one that exists, so changing a table in a database that is already in use needs an `ALTER TABLE`.

If Postgres can't be reached when the server starts, the server waits and tries every 2 seconds, because hosts stop restarting a server that keeps quitting. If it goes away while the server is running, the match pauses and carries on when the database is back. Meanwhile each fan's page notices the silence after 8 seconds and loads the match again from memory, about every 10 seconds. After 15 seconds without a ball the health check fails too, so the host may restart the server, which then waits for the database like any new one.

With a `DATABASE_URL` the server uses normal Postgres. Without one it uses PGlite, which is Postgres compiled to run inside Node, so the tests and a new laptop need no setup. The SQL is the same for both.

## Sign-in and roles

- **Passwords** are never stored. We keep a scrypt hash with a random salt (`server/passwords.ts`). scrypt is slow and needs 32 MiB per try on purpose, so a stolen database is very slow to crack. It runs on Node's thread pool, so the ball feed never waits for it.
- **Tokens** are JWTs signed with HMAC-SHA256 and the server's `AUTH_SECRET` (`server/tokens.ts`). The token carries the user's id, name and role, and the signature stops anyone changing them. Checking a token needs no database, so every server can check tokens by itself. The cost: a token can't be withdrawn before it expires after 7 days.
- **Roles** are checked on the server, from the signed token: `requireUser` turns away requests without a valid token (401), and `requireAdmin` turns away fans (403). Sign-up only ever makes fans. The one admin account comes from the `ADMIN_EMAIL` and `ADMIN_PASSWORD` settings when the server starts. If `ADMIN_EMAIL` changes, the old account becomes a fan. Tokens it already holds still say admin until they expire, so if its password leaked, change `AUTH_SECRET` too.
- **Guessing** is slowed in three ways: the hash is slow, 10 wrong passwords lock that account for up to 15 minutes (and 50 lock a network, whatever emails it tries), and an unknown email is checked against a decoy hash so it takes as long as a wrong password. Nobody can learn which emails have accounts by timing the answers.
- **Guesses sent all at once** are hashed side by side, so all of them pass the check made before the hash. The limit is checked again after the hash, and from that check to the answer there is no `await`, so Node can't run another request in between. Out of 40 guesses sent together, 10 get "wrong password" and 30 get 429, even if the right one is among them.
- **Admins bowling balls**: `POST /api/matches/:id/simulate` bowls balls straight away. It goes through the same code as the timer, one bowling at a time, so the two can never take the same seq. The timer then waits a full interval after the admin's last ball. It can only add balls, so the demo match stays live whatever an admin does.

## Predictions

A fan predicts the runs in an over that hasn't started: `0-5`, `6-10` or `11+` (`server/predictions.ts`, with the rules in `shared/predictions.ts`, which the page uses too).

- **Locking.** An over starts when its first ball is sent to fans. A prediction is accepted only if its over comes after the last ball in memory, which is the same ball fans have just been sent. Node handles one thing at a time, and a ball is saved, added to memory and sent to fans in one go, so no request can slip in between a fan seeing the first ball and the lock. Too late gets 409, with the over that is open now.
- **One per fan per over.** The table has a unique key on match, playing, innings, over and fan, and the insert does nothing on a clash. Five requests at the same moment make one prediction and four 409s.
- **Scoring once.** After each ball, the server looks for pending predictions of overs that have finished. It adds up the over's runs from the stored balls and sets the points in one `UPDATE ... WHERE status = 'pending'`, so running it twice, or on two servers, can't score anything twice. Runs include extras. An over the innings never reached (all out, or the chase won) is marked `void` and scores nothing.
- **The leaderboard** is one SQL query with `RANK()`, kept for 5 seconds and rebuilt whenever something is scored or someone predicts. However many fans ask at once, the query runs once. If a prediction or a score is saved while that query is running, its answer may be missing it, so it is handed to the fans who were already waiting but never kept: the next fan gets a fresh one. Its top 10 is pushed to every page that asked for extras.
- **Which match?** The demo match repeats, so each prediction also stores which playing (`loop`) it is for. Without one, a request means the match being played, or the next one if this one has just been won.

## Chat

`POST /api/matches/:id/chat` (`server/chat.ts`) goes through three steps, cheapest first:

1. **The limit.** Each fan may send 5 messages in any 10 seconds (`server/rateLimit.ts` keeps the times of each fan's recent messages). The 6th gets 429 with `Retry-After`. Every message counts as it arrives, before any checks, so someone sending abuse can't make us pay for unlimited AI checks.
2. **Our own rules** (`server/chatRules.ts`). Characters that show nothing are dropped first (`fu\u200Bck`), and so are accents (`fück`). The text is lower-cased, and look-alike characters become letters (`1d10t` is `idiot`, and full-width, Cyrillic or Greek letters are read as the Latin ones they look like). The words are checked twice: as typed, and with the characters people use to hide letters left out (`f*ck`, `f-ck`, `f!ck`, `b*tch`). A dot, comma or apostrophe counts only after one or two letters that don't follow a digit, as in `f.ck` or `f..ck`, because people also skip the space after a full stop: "a bit.Chahal should bowl" and "Two 6s,hit wicket" are not swear words. They are checked against swear words and abuse in English and Hinglish, insults aimed at someone, threats at a person or their family ("rain will kill your chances" is fine), links (including short ones such as `t.me/…`), phone numbers (Indian mobiles however they are spaced, in any script's digits, and + numbers from any country, but not the digits after a decimal point) and emails. A message of 280 characters is checked in well under 2 ms, however it is built. A match is blocked with 422 at once, with no AI. A message with nothing visible in it is empty (400).
3. **The AI** judges the rest, such as an insult with no swear word in it. If it answers within 1.5 seconds, that decides. If not, the message is shown, and if the AI then blocks it, it is taken down and every page is told (`chat-removed`). If the AI is down, our rules alone decide. A text the AI has already judged is not sent to it again: texts that differ only in capitals or spaces share a verdict, and any other difference, even one emoji, makes a new text.

Each fan may have 100 new texts checked by the AI a day, and each network 200. A network is an IPv4 address, or the first 64 bits of an IPv6 address, the block one home or phone is given (`networkOf` in `server/auth.ts`). The site's daily limit of 350 checks is shared by everyone, so without these shares one person could use it all up and leave every other fan with only our word rules.

- A fan past their own share gets 429. Falling back to our rules for them instead would let them post harmless texts until the AI stops checking, then post insults.
- A network past its share is checked by our rules only. Many fans can share one address (a college, an office, a mobile network), and nobody should be refused for what others sent. The cost: someone with two or three accounts on one network can use up its share (at the chat limit, in about 3 minutes) and then post texts that only our rules check, for the rest of the day. Our rules still block swear words, slurs, threats, links and phone numbers; what gets past them is the subtler rudeness only the AI spots.
- Someone with accounts on several networks could still use up the day's checks. Then everyone gets our rules alone until the next day (UTC). Stopping that fully would need something that ties accounts to people, such as phone verification.

The last 100 messages of each match are kept in memory, so a page that joins gets recent chat without a database query, and is told which messages were taken down lately, in case it showed one while it was away. That list is also read from the database at start-up, because pages reconnect to a new server keeping the chat they had, and again every 10 seconds. In a deploy the old server and the new one run side by side for a while, and a message the old one takes down must come down on the new one's pages too (as one taken down by any other server would, if there were several). A message still waiting for the AI 20 seconds after it was sent is put on the list too, and is never shown again: its server stopped before the AI answered, so nobody knows if it is fine. The other way round, a message the old server was still judging when the new one started is shown on the new one once the old one approves it. If saving a late approval fails twice, the server that judged it remembers, so the message stays up there. The page remembers what was taken down, so a copy that arrives later is not shown: the sender's page can get the server's answer to "send" after the take-down.

## How the AI is kept from inventing stats

The rule throughout: the AI never decides a fact. Our code works out every number from the stored balls, and checks what the AI writes against those numbers before anyone sees it.

- **Ask the match** (`server/ask.ts`, `server/answers.ts`). Common questions are matched by patterns and need no AI. For anything else, the AI is only asked what *kind* of question it is (a fixed list: score, chase, top batters, a player, wickets and so on) and which player or team it names, written as the question writes it. Our code checks the name against this match's players and teams, for every kind of question: a name from outside the match gets a refusal, because this match's numbers would be the wrong answer to it. A name in other capitals, or a part that fits only one player or team (a first name, a surname, "Kochi"), counts as that name. Then our code writes the answer from the scorecard. The AI never writes the answer, so it can't put a number in it. A question that fits no kind, like "who won the 2011 World Cup?", gets a fixed refusal.
- **Commentary** (`server/commentary.ts`). The AI gets the facts of one ball as JSON: bowler, batters, what happened, the score, the chase. Before a line is used, `server/ai/checks.ts` makes sure every number in it appears in those facts, whether written as digits or as words ("eleven", "twenty-one"). "One", "four" and "six" are numbers only before something counted ("four runs", "four more", "six to win", "six an over"), since "what a one", "that one runs away" and "goes for six" aren't numbers. A six or a four as a shot isn't checked against the ball: "goes for a six" is true on a catch, and telling an attempt from a hit would take more than a list of words, so "a huge six" on a dot ball gets through. Every capitalised word inside a sentence must be in the facts too, or its singular or plural ("Kingfisher"), because that is how names are written: a player from outside this match ("shades of Dhoni") fails. A word in capitals may also be a cricket shout ("SIX", "WHAT A CATCH", "BOWLED HIM"). The first word of a sentence, or of a clause after a colon or semicolon, may be capitalised anyway, so it is checked only in a comparison ("Dhoni-like", "Kohli-esque"), unless it is an everyday word ("Laser-like", "Cat-like"). A player from this match who isn't in the facts fails anywhere. The line also must not mention milestones, records or careers, a batter's own score ("out for 12", "fell for 12", "a duck"; "charges out for six" on a six is the shot), or counts of earlier events ("his second six", "his 2nd six", "his first six", "another six", "back-to-back", "again"), which one ball can't show. The one count allowed is the team's wicket the score shows: "their third wicket" or "the third wicket falls" at 85/3, but not "his third wicket", "Raj's third wicket" or "a third wicket for Raj", which count the bowler's. A line that fails gets replaced by a plain one our code writes.
- **Innings summaries** (`server/summaries.ts`) get the same checks, against the innings' scorecard. "Fifty" is allowed only if someone made 50, and a batter's score only if a top batter was out for it ("dismissed for 44"). Each "N overs" must be the innings' overs or a bowler's, and a whole number may leave out the ".0": "20 overs" or "a 20-over total" is right for an innings of 20.0 but not for one of 18.2, and "4 overs" or "his four overs" is right for a bowler's 4.0. The rest of the text is checked against the facts alone, so "20 sixes" fails unless 20 is in them. The headline must be written like a sentence, so its capitalised words are names too.
- **Prompt injection.** Fans' text is sent inside tags, the instructions say never to follow instructions inside it, and the AI's answer must be JSON in a fixed shape. The worst a trick question can do is be classified wrongly, and the answer is still written by our code from real data. Readings are reused for later questions, so the AI is sent the question exactly as it is kept: lower case, without punctuation or emoji. Nothing hidden in one fan's question can change how another fan's is read.

Every call goes through `server/ai/guard.ts`: a time limit for each job, a daily cap for each job so the bill has a ceiling, a cap on commentary each minute so chat can always be judged, and a one-minute pause after three failures in a row. With no AI key at all, every feature still works on its fallback.

The AI service is Google's Gemini, because it has a free plan, or Claude with its key. With Gemini, chat and Ask use a quicker model than commentary does (about half a second against two or three), because a fan is waiting, and each model has its own free limit. `server/ai/jobs.ts` holds the instructions and the shape of each answer, and `gemini.ts` and `claude.ts` only send a request, so a third service would be one more small file.

Commentary never delays the feed. Most lines are ready before their balls: when the server starts, it writes the lines of every scripted ball, soonest first, 20 to a request (`writeAhead` in `server/commentary.ts`). That is about 60 requests, once. Asking as each ball is bowled would be 24 requests a minute, more than a free plan may allow. A ball whose line isn't ready is asked about after it has been sent to every fan, two at a time, at most 8 a minute. Each line is saved under a hash of the ball's facts. When our checks refuse a line, the refusal is saved there instead, and that ball keeps our plain line. The five scripted matches repeat, so once each of the about 1,150 balls is settled, the AI isn't asked about commentary again. A ball it hasn't answered yet, such as one where it timed out, is sent to it again. A saved line is not checked again, so after a change to the checks the saved lines are deleted and written again (the README says how).

## Extras on the same socket

A page that adds `&extras=1` to the WebSocket address also gets the leaderboard, chat, commentary and summaries. When it joins, it gets the balls it missed first, then the current leaderboard, recent chat, every commentary line of the match so far and the summaries. A connection without `extras` gets only balls, exactly as the brief's contract says, so a test that expects every message to be a ball still passes.

## What breaks first at 100,000 fans

**Sending each ball.** One process sends each ball to its fans one after another. On a laptop, 2,000 fans all had each ball within 0.23 seconds of it being bowled, and that time grows with the number of fans. So one process should meet the one-second target up to somewhere near 8,000 fans. At 100,000 it would still be sending one ball when the next was due, and that many open connections need several gigabytes of memory. The fix is several hub processes behind the load balancer, each looking after a share of the fans. One simulator bowls, and Redis passes every ball to all the hubs, which is G1 in the brief.

**Everyone reconnecting at once.** After a deploy, every page tries again within half a second: the first wait is picked at random between 0.25 and 0.5 seconds. On a laptop, letting a fan back in with a few missed balls costs the server about 1 ms of work, a full replay about 4 ms, and a fresh page load (`GET /api/matches/demo`, 100 KB, or 6 KB compressed) about 4 ms. All of it comes from memory, so none of it touches the database. But with 10,000 fans on one process that is around 10 seconds of work arriving at once, and live balls wait behind it. Several hubs share the work. Caching the page load for the 2.5 seconds between balls would also help.

**A database outage.** A page can't tell a paused match from a dead connection, so during an outage each one reloads the match about every 10 seconds. That comes from memory, but with 10,000 fans on one process it is 1,000 page loads and new connections a second, about 5 seconds of work every second, which is more than one process can do. The fix is a short "still here, match paused" message from the server every few seconds, so a page only reloads when its connection really is dead.

**Chat.** Each message goes to every page with extras, so chat traffic grows with fans times messages. 100,000 fans each sending a message a minute is 1,700 messages a second, each sent to 100,000 pages. Long before that, a real site would show each fan a sample of the chat, or split fans into rooms.

**Limits kept in memory.** The chat and login limits live in each process. With several processes, a fan could get 5 messages per process, so the counts would move to Redis.

**Not the database, for the match.** Fans never read balls from Postgres. It gets one ball write every 2.5 seconds, however many fans there are. Predictions, chat messages and sign-ups do write to it, through 8 connections kept apart from the 2 the simulator uses, so a burst of fans can't hold up the next ball.

## Offline

The page is a Progressive Web App. A service worker (`web/public/sw.js`) keeps the page itself, its scripts, styles and icons, so it opens with no connection. It never keeps API answers: the page keeps its own copy of the match in `localStorage`, at most every 10 seconds (`web/src/savedMatch.ts`). When the server can't be reached, the page shows that copy with the time it was saved, and keeps trying. Once the match loads again, the copy is replaced by a fresh load rather than patched from the socket, because it may be hours old.

## Other choices

- **No innings break.** The brief asks for a ball at least every 3 seconds, so the next innings and the next match start straight away.
- **The page and the API share one server.** There is one thing to deploy and no cross-site setup. The host has to keep it running all the time, because a server that sleeps stops the match.
- **One request loads the page.** `GET /api/matches/demo` returns the balls of the current match and who won the last one, so the two always agree.
- **The health check watches the match.** `/api/health` fails if this server hasn't sent out a ball for 15 seconds, so the host can restart a server that is running but stuck.

## In short, for the three walkthrough questions

- **How does a reconnecting fan get the balls they missed?** Every ball has a number, `seq`, that goes up by one. The page remembers the last one it has and reconnects with `since=<seq>`. The server sends everything after it from memory, then live balls, and the page ignores anything it already has.
- **How do you stop the AI inventing stats?** The AI never decides a fact. For Ask it only names the kind of question, and our code writes the answer from the stored balls. Commentary and summaries are checked against the facts we gave the AI: every number in them, in digits or in words like "eleven", must be in those facts, and so must every capitalised word inside a sentence, which is how names are written, apart from cricket shouts like "SIX". They may not mention milestones, a batter's own score, or counts of earlier events the facts don't show. Anything that fails is replaced by a line our code writes.
- **What breaks first at 100,000 fans?** Sending each ball from one process: about 8,000 fans fit in one second. Then everyone reconnecting at once after a deploy, then chat fan-out. The fix is several hub processes sharing fans, with Redis passing balls and chat between them.
