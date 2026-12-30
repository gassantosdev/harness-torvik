-- Personal data: only here, never in the project nor in the logs.
CREATE TABLE recipients (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('discord', 'telegram', 'whatsapp-evolution', 'whatsapp-meta')),
  address TEXT NOT NULL,
  -- important: only what needs the user, and the end of the run.
  scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'important')),
  UNIQUE (project_id, platform, address)
) STRICT;

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  run_id INTEGER REFERENCES runs (id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  -- Without the recipients: they are read when it is sent.
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- Two processes must not send the same event.
  claimed_until INTEGER NOT NULL DEFAULT 0,
  delivered_at INTEGER,
  error TEXT
) STRICT;
CREATE INDEX events_to_send ON events (project_id, created_at) WHERE delivered_at IS NULL;
