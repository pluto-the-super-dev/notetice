-- Who created each note (user ID from the meta document); NULL for notes from before
-- identities existed. Derived cache like the rest of notes_index.
ALTER TABLE notes_index ADD COLUMN created_by TEXT;
