-- Until when the run waits for the quota. Empty when it is not waiting.
ALTER TABLE runs ADD COLUMN waiting_until INTEGER;
