-- What each recipient answered: only who failed receives the event again.
CREATE TABLE deliveries (
  event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES recipients (id) ON DELETE CASCADE,
  delivered_at INTEGER,
  -- The code of the cause, never what the webhook wrote.
  error TEXT,
  PRIMARY KEY (event_id, recipient_id)
) STRICT;
CREATE INDEX deliveries_of_recipient ON deliveries (recipient_id);
