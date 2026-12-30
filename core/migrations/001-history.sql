-- Times are in milliseconds since 1970.
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root TEXT NOT NULL
) STRICT;

CREATE TABLE runs (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  document TEXT NOT NULL,
  pid INTEGER NOT NULL,
  -- When the process started: a PID alone may be reused.
  pid_start TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'failure', 'interrupted')),
  message TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
) STRICT;
CREATE UNIQUE INDEX one_run_per_project ON runs (project_id) WHERE ended_at IS NULL;
CREATE INDEX runs_by_project ON runs (project_id);

CREATE TABLE features (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  doc TEXT NOT NULL,
  name TEXT NOT NULL,
  -- Both come from the roadmap: empty for a document run on its own.
  position INTEGER,
  depends_on TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('waiting', 'running', 'done', 'failed', 'blocked')),
  UNIQUE (project_id, doc)
) STRICT;

CREATE TABLE phases (
  id INTEGER PRIMARY KEY,
  feature_id INTEGER NOT NULL REFERENCES features (id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'removed')),
  UNIQUE (feature_id, number)
) STRICT;

CREATE TABLE tasks (
  id INTEGER PRIMARY KEY,
  phase_id INTEGER NOT NULL REFERENCES phases (id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  -- unconfirmed: the agent says it is ready, and the phase is not approved yet.
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'unconfirmed', 'done')),
  UNIQUE (phase_id, code)
) STRICT;

CREATE TABLE attempts (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  phase_id INTEGER NOT NULL REFERENCES phases (id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'approved', 'rejected', 'stopped')),
  reason TEXT,
  -- The full text stays in the project: it may quote code.
  report TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  UNIQUE (run_id, phase_id, number)
) STRICT;
CREATE INDEX attempts_by_phase ON attempts (phase_id);

CREATE TABLE steps (
  id INTEGER PRIMARY KEY,
  attempt_id INTEGER NOT NULL REFERENCES attempts (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('implement', 'check', 'review')),
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'pass', 'fail', 'stopped')),
  cost_usd REAL,
  session_id TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
) STRICT;
CREATE INDEX steps_by_attempt ON steps (attempt_id);
