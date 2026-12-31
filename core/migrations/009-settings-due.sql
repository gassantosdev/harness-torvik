-- 1: `vik init` finished, and its settings were not sent yet. The projects from
-- before this column owe nothing.
ALTER TABLE projects ADD COLUMN settings_due INTEGER NOT NULL DEFAULT 0 CHECK (settings_due IN (0, 1));
