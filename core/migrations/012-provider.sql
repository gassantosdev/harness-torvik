-- The agent of each session, and its tokens when it does not tell the cost.
ALTER TABLE steps ADD COLUMN provider TEXT;
ALTER TABLE steps ADD COLUMN tokens INTEGER;
