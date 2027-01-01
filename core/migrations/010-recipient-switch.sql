-- 0: switched off by the user. It stays registered and receives nothing.
ALTER TABLE recipients ADD COLUMN is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1));
