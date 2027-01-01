-- A new place to go on from: the checks of the last phase, after the review.
ALTER TABLE attempts ADD COLUMN next_step TEXT CHECK (next_step IN ('implement', 'checks', 'review', 'final'));
UPDATE attempts SET next_step = resume_step;
ALTER TABLE attempts DROP COLUMN resume_step;
ALTER TABLE attempts RENAME COLUMN next_step TO resume_step;
