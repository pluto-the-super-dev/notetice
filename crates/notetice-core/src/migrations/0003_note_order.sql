-- Manual order of notes among their siblings (fractional index key from the meta document).
-- Derived cache like the rest of notes_index; NULL means the note has no key yet.
ALTER TABLE notes_index ADD COLUMN sort_order TEXT;
