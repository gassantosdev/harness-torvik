-- The unfinished code, as a commit outside every branch.
ALTER TABLE attempts ADD COLUMN work_ref TEXT;
-- Where to go on from. Empty when the work must not be resumed.
ALTER TABLE attempts ADD COLUMN resume_step TEXT CHECK (resume_step IN ('implement', 'checks', 'review'));
-- The phase in the document when the attempt started.
ALTER TABLE attempts ADD COLUMN spec_hash TEXT;
