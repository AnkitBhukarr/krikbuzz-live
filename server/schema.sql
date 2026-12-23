-- Two servers can start at the same moment, and both creating the same table is an error.
-- This lock makes the second one wait until the first has finished.
SELECT pg_advisory_xact_lock(1);

CREATE TABLE IF NOT EXISTS matches (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One row per delivery, and rows never change. `data` is the ball exactly as fans receive it.
-- The primary key is what makes the feed trustworthy: a match can never have two different
-- balls with the same seq, even if two servers try.
CREATE TABLE IF NOT EXISTS balls (
  match_id text    NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  seq      integer NOT NULL CHECK (seq > 0),
  data     jsonb   NOT NULL,
  PRIMARY KEY (match_id, seq)
);

INSERT INTO matches (id, name) VALUES ('demo', 'Shimla Snowcaps v Kochi Kingfishers')
ON CONFLICT (id) DO NOTHING;

-- Fans and admins. The email is kept as typed and returned that way. email_key is the same
-- address in lower case, so Asha@x.com and asha@x.com are one account, enforced by the database.
-- Only a slow, salted hash of each password is kept (passwords.ts).
CREATE TABLE IF NOT EXISTS users (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text NOT NULL,
  email_key     text NOT NULL UNIQUE,
  name          text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per fan per over. The UNIQUE key is the rule "one prediction per fan per over", and
-- the database enforces it even for two requests at the same moment, or on two servers.
-- match_loop says which playing of the demo match, because every playing has the id "demo".
-- (The columns aren't called loop and over, because OVER is a word in SQL.)
-- Points are set once, while the status is still 'pending', so nothing can be counted twice.
CREATE TABLE IF NOT EXISTS predictions (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id   text    NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  match_loop integer NOT NULL CHECK (match_loop >= 0),
  innings    integer NOT NULL CHECK (innings IN (1, 2)),
  over_no    integer NOT NULL CHECK (over_no BETWEEN 0 AND 19),
  user_id    integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  bucket     text    NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status     text    NOT NULL DEFAULT 'pending',
  over_runs  integer,
  points     integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  scored_at  timestamptz,
  UNIQUE (match_id, match_loop, innings, over_no, user_id),
  -- Waiting, scored with points, or void (the over was never bowled): nothing in between.
  CHECK ((status = 'pending' AND points IS NULL AND over_runs IS NULL)
      OR (status = 'scored' AND points IN (0, 3, 10) AND over_runs >= 0)
      OR (status = 'void' AND points IS NULL))
);
CREATE INDEX IF NOT EXISTS predictions_pending ON predictions (match_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS predictions_by_user ON predictions (user_id, id);

-- Fan chat. A message the AI blocks after it was already shown gets removed_at, so there is a
-- record of what happened. moderation says who checked it: the AI, only our word list (when
-- the AI was off), or nobody yet (shown while the AI was still deciding).
CREATE TABLE IF NOT EXISTS chat_messages (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id   text    NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id    integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text       text    NOT NULL,
  moderation text    NOT NULL CHECK (moderation IN ('ai', 'rules', 'pending')),
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_by_match ON chat_messages (match_id, id);

-- Text the AI wrote, kept so it is written only once. The key is 'commentary:' or 'summary:'
-- followed by a SHA-256 of exactly the facts the AI was given. The scripted matches repeat,
-- so the same ball gives the same facts and reuses its line every time it comes round.
CREATE TABLE IF NOT EXISTS ai_texts (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
