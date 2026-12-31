-- WhatsApp is one channel: n8n chooses which service delivers it. The same
-- number, registered for both, becomes one recipient.
--
-- Dropping `recipients` would also delete the deliveries that point to it, and
-- the notifications would be sent again. So both are copied, and the old
-- `deliveries` goes first. Renaming updates the reference between the new ones.
CREATE TABLE new_recipients (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('discord', 'telegram', 'whatsapp')),
  address TEXT NOT NULL,
  -- important: only what needs the user, and the end of the run.
  scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'important')),
  UNIQUE (project_id, platform, address)
) STRICT;
-- With different scopes, the wider one stays, and nobody stops receiving:
-- 'all' comes before 'important'.
INSERT INTO new_recipients (id, project_id, platform, address, scope)
SELECT min(id), project_id, iif(platform LIKE 'whatsapp-%', 'whatsapp', platform) AS channel, address, min(scope)
FROM recipients GROUP BY project_id, channel, address;

CREATE TABLE new_deliveries (
  event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES new_recipients (id) ON DELETE CASCADE,
  delivered_at INTEGER,
  -- The code of the cause, never what the webhook wrote.
  error TEXT,
  PRIMARY KEY (event_id, recipient_id)
) STRICT;
-- Received by one of the two is received.
INSERT INTO new_deliveries (event_id, recipient_id, delivered_at, error)
SELECT deliveries.event_id, new_recipients.id, max(deliveries.delivered_at),
  iif(max(deliveries.delivered_at) IS NULL, max(deliveries.error), NULL)
FROM deliveries
JOIN recipients ON recipients.id = deliveries.recipient_id
JOIN new_recipients ON new_recipients.project_id = recipients.project_id
  AND new_recipients.address = recipients.address
  AND new_recipients.platform = iif(recipients.platform LIKE 'whatsapp-%', 'whatsapp', recipients.platform)
GROUP BY deliveries.event_id, new_recipients.id;

DROP TABLE deliveries;
DROP TABLE recipients;
ALTER TABLE new_recipients RENAME TO recipients;
ALTER TABLE new_deliveries RENAME TO deliveries;
CREATE INDEX deliveries_of_recipient ON deliveries (recipient_id);
