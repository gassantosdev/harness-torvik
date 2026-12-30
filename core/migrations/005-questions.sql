-- Why the feature did not go on.
ALTER TABLE features ADD COLUMN reason TEXT;

-- What a run asks the user. It waits here, not in the terminal: the panel may be closed.
CREATE TABLE questions (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  feature_id INTEGER NOT NULL REFERENCES features (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('failure', 'approval')),
  notice TEXT,
  -- Empty after a key cancels the countdown.
  deadline INTEGER,
  answer TEXT CHECK (answer IN ('continue', 'guide', 'restart', 'skip', 'exit', 'none')),
  guidance TEXT,
  asked_at INTEGER NOT NULL,
  answered_at INTEGER
) STRICT;
CREATE INDEX questions_by_run ON questions (run_id);
