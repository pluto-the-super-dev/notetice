-- Comments read from note documents (derived cache, rebuilt from the docs). Comment IDs repeat
-- in duplicated notes, so rows are keyed by note too.
CREATE TABLE comments_index (
  note_id       TEXT NOT NULL,
  comment_id    TEXT NOT NULL,
  thread_id     TEXT NOT NULL,
  workspace_id  TEXT NOT NULL,
  author_id     TEXT,                    -- user ID; NULL if unreadable
  kind          TEXT NOT NULL,           -- 'inline' | 'page'
  position      INTEGER NOT NULL,        -- 0 = started the thread
  created_at    INTEGER NOT NULL,
  deleted_at    INTEGER,                 -- soft delete of the comment or its thread
  resolved      INTEGER NOT NULL DEFAULT 0,
  excerpt       TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (note_id, comment_id)
);
CREATE INDEX idx_comments_ws_time ON comments_index(workspace_id, created_at DESC);
CREATE INDEX idx_comments_thread  ON comments_index(note_id, thread_id);

-- Which Inbox items the local user has seen. Local only, never synced (and not a cache:
-- it is not rebuilt).
CREATE TABLE inbox_reads (
  note_id     TEXT NOT NULL,
  comment_id  TEXT NOT NULL,
  read_at     INTEGER NOT NULL,
  PRIMARY KEY (note_id, comment_id)
);
