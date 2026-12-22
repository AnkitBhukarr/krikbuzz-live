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

-- Fans and admins. Emails are stored in lower case, so one address can't sign up twice by
-- changing its capitals. Only a slow, salted hash of each password is kept (passwords.ts).
CREATE TABLE IF NOT EXISTS users (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text NOT NULL UNIQUE,
  name          text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
