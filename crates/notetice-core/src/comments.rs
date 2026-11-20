//! Comments: read from note documents, indexed in SQLite, and turned into the Inbox.
//!
//! Threads live inside each note's Y.Doc, in the `Y.Map "threads"` written by BlockNote's
//! comment thread store (the frontend's `NoteThreadStore` writes the same layout):
//!
//! ```text
//! Y.Map "threads" → thread_id → Y.Map { id, createdAt, updatedAt, resolved, resolvedBy,
//!                                       resolvedUpdatedAt, metadata, deletedAt?,
//!                                       comments: Y.Array<Y.Map { id, userId, createdAt,
//!                                         updatedAt, deletedAt?, body, reactionsByUser,
//!                                         metadata }> }
//! ```
//!
//! Timestamps are unix ms (JS numbers). `body` is a BlockNote document (JSON). Page-level
//! threads carry `metadata: { kind: "page" }`; the rest are anchored to text in the note.
//! Deleting is always a soft delete (`deletedAt`), so comments are never removed from the doc.

use rusqlite::{Connection, params};
use serde::Serialize;
use uuid::Uuid;
use yrs::any::Number;
use yrs::{Any, Array, Doc, Map, MapRef, Out, ReadTxn, Transact};

use crate::db::Store;
use crate::error::Result;
use crate::ids::now_ms;

/// Name of the map holding a note's comment threads; must match the frontend.
pub const THREADS_MAP: &str = "threads";
/// Longest excerpt kept in the index, in characters.
const EXCERPT_CHARS: usize = 200;
/// Most Inbox items returned.
const INBOX_LIMIT: u32 = 200;

/// Where a thread is attached.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ThreadKind {
    /// Anchored to a text selection in the note.
    Inline,
    /// About the whole note, shown under its title.
    Page,
}

impl ThreadKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Inline => "inline",
            Self::Page => "page",
        }
    }
}

/// One comment as read from a note document.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommentRow {
    /// Comment ID (a string; IDs written by older BlockNote stores are not UUIDv7).
    pub comment_id: String,
    /// Thread ID.
    pub thread_id: String,
    /// Author's user ID, if it parses as a UUID.
    pub author_id: Option<Uuid>,
    /// Thread kind.
    pub kind: ThreadKind,
    /// Position in its thread (0 = the comment that started it).
    pub position: u32,
    /// Unix ms.
    pub created_at: i64,
    /// Soft-delete time (unix ms), for the comment or its whole thread.
    pub deleted_at: Option<i64>,
    /// Whether the thread is resolved.
    pub resolved: bool,
    /// Plain-text start of the comment body.
    pub excerpt: String,
}

/// A comment someone else wrote that concerns the local user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxItem {
    /// Comment ID.
    pub comment_id: String,
    /// Thread ID.
    pub thread_id: String,
    /// Note the comment is on.
    pub note_id: Uuid,
    /// Title of that note.
    pub note_title: String,
    /// Author's user ID.
    pub author_id: Option<Uuid>,
    /// Thread kind.
    pub kind: ThreadKind,
    /// Whether this comment started its thread.
    pub starts_thread: bool,
    /// Unix ms.
    pub created_at: i64,
    /// Plain-text start of the comment.
    pub excerpt: String,
    /// Whether the user has seen it.
    pub read: bool,
}

/// Identifies a comment within a note (comment IDs repeat in duplicated notes).
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentRef {
    /// Note ID.
    pub note_id: Uuid,
    /// Comment ID.
    pub comment_id: String,
}

fn any_of<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> Option<Any> {
    match map.get(txn, key) {
        Some(Out::Any(a)) => Some(a),
        _ => None,
    }
}

fn str_of<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> Option<String> {
    match any_of(map, txn, key) {
        Some(Any::String(s)) => Some(s.to_string()),
        _ => None,
    }
}

#[allow(clippy::cast_possible_truncation)]
fn int_of<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> Option<i64> {
    match any_of(map, txn, key) {
        Some(Any::Number(Number::Int(i))) => Some(i),
        Some(Any::Number(Number::Float(f))) => Some(f as i64),
        _ => None,
    }
}

/// Collects the text of a BlockNote document (JSON) in order.
fn collect_text(value: &Any, out: &mut String) {
    match value {
        Any::Array(items) => items.iter().for_each(|v| collect_text(v, out)),
        Any::Map(map) => {
            if let Some(Any::String(text)) = map.get("text") {
                out.push_str(text);
            }
            for key in ["content", "children"] {
                if let Some(child) = map.get(key) {
                    if key == "children" && !out.is_empty() && !out.ends_with(' ') {
                        out.push(' ');
                    }
                    collect_text(child, out);
                }
            }
        }
        // Inline content given as a plain string.
        Any::String(text) => out.push_str(text),
        _ => {}
    }
}

fn excerpt(body: Option<&Any>) -> String {
    let mut text = String::new();
    if let Some(body) = body {
        collect_text(body, &mut text);
    }
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match text.char_indices().nth(EXCERPT_CHARS) {
        Some((i, _)) => format!("{}…", &text[..i]),
        None => text,
    }
}

/// Reads every comment (including soft-deleted ones) from a note document.
pub fn read_comments(doc: &Doc) -> Vec<CommentRow> {
    let threads = doc.get_or_insert_map(THREADS_MAP);
    let txn = doc.transact();
    let mut rows = Vec::new();
    for (thread_key, value) in threads.iter(&txn) {
        let Out::YMap(thread) = value else { continue };
        let thread_id = str_of(&thread, &txn, "id").unwrap_or_else(|| thread_key.to_owned());
        let kind = match any_of(&thread, &txn, "metadata") {
            Some(Any::Map(m)) if matches!(m.get("kind"), Some(Any::String(k)) if &**k == "page") => {
                ThreadKind::Page
            }
            _ => ThreadKind::Inline,
        };
        let resolved = matches!(any_of(&thread, &txn, "resolved"), Some(Any::Bool(true)));
        let thread_deleted = int_of(&thread, &txn, "deletedAt");
        let Some(Out::YArray(comments)) = thread.get(&txn, "comments") else {
            continue;
        };
        for (position, item) in comments.iter(&txn).enumerate() {
            let Out::YMap(comment) = item else { continue };
            let Some(comment_id) = str_of(&comment, &txn, "id") else {
                continue;
            };
            rows.push(CommentRow {
                comment_id,
                thread_id: thread_id.clone(),
                author_id: str_of(&comment, &txn, "userId").and_then(|u| Uuid::parse_str(&u).ok()),
                kind,
                position: u32::try_from(position).unwrap_or(u32::MAX),
                created_at: int_of(&comment, &txn, "createdAt").unwrap_or(0),
                deleted_at: int_of(&comment, &txn, "deletedAt").or(thread_deleted),
                resolved,
                excerpt: excerpt(any_of(&comment, &txn, "body").as_ref()),
            });
        }
    }
    rows
}

/// Replaces the indexed comments of a note with what its document holds now.
pub(crate) fn reindex(
    conn: &Connection,
    workspace_id: Uuid,
    note_id: Uuid,
    doc: &Doc,
) -> Result<()> {
    let note = note_id.to_string();
    conn.execute("DELETE FROM comments_index WHERE note_id = ?1", [&note])?;
    let mut insert = conn.prepare(
        "INSERT OR REPLACE INTO comments_index
           (note_id, comment_id, thread_id, workspace_id, author_id, kind, position,
            created_at, deleted_at, resolved, excerpt)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
    )?;
    for row in read_comments(doc) {
        insert.execute(params![
            note,
            row.comment_id,
            row.thread_id,
            workspace_id.to_string(),
            row.author_id.map(|a| a.to_string()),
            row.kind.as_str(),
            row.position,
            row.created_at,
            row.deleted_at,
            row.resolved,
            row.excerpt,
        ])?;
    }
    Ok(())
}

/// Marks as read everyone else's comments in the threads `user_id` has written in, up to their
/// latest comment there: replying means they saw what came before.
pub(crate) fn mark_answered_read(conn: &Connection, note_id: Uuid, user_id: Uuid) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO inbox_reads (note_id, comment_id, read_at)
         SELECT c.note_id, c.comment_id, ?3 FROM comments_index c
         WHERE c.note_id = ?1 AND c.author_id IS NOT ?2
           AND c.created_at <= (SELECT MAX(m.created_at) FROM comments_index m
                                WHERE m.note_id = c.note_id AND m.thread_id = c.thread_id
                                  AND m.author_id = ?2)",
        params![note_id.to_string(), user_id.to_string(), now_ms()],
    )?;
    Ok(())
}

/// Marks every comment currently in a note as read (used for duplicated notes, whose copied
/// comments are not news).
pub(crate) fn mark_note_read(conn: &Connection, note_id: Uuid) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO inbox_reads (note_id, comment_id, read_at)
         SELECT note_id, comment_id, ?2 FROM comments_index WHERE note_id = ?1",
        params![note_id.to_string(), now_ms()],
    )?;
    Ok(())
}

impl Store {
    /// The local user's Inbox: comments by other people, newest first, that are in threads the
    /// user wrote in, or that start a thread on a note the user created. Deleted comments and
    /// comments on trashed notes are left out.
    ///
    /// # Errors
    /// Fails on a database error.
    pub fn inbox(&self, workspace_id: Uuid) -> Result<Vec<InboxItem>> {
        let me = self.user_id().to_string();
        let mut stmt = self.conn.prepare(
            "SELECT c.comment_id, c.thread_id, c.note_id, n.title, c.author_id, c.kind,
                    c.position, c.created_at, c.excerpt, r.read_at IS NOT NULL
             FROM comments_index c
             JOIN notes_index n ON n.id = c.note_id
             LEFT JOIN inbox_reads r ON r.note_id = c.note_id AND r.comment_id = c.comment_id
             WHERE c.workspace_id = ?1 AND c.deleted_at IS NULL AND n.deleted_at IS NULL
               AND c.author_id IS NOT ?2
               AND (EXISTS (SELECT 1 FROM comments_index m
                            WHERE m.note_id = c.note_id AND m.thread_id = c.thread_id
                              AND m.author_id = ?2)
                    OR (c.position = 0 AND (n.created_by = ?2 OR n.created_by IS NULL)))
             ORDER BY c.created_at DESC, c.comment_id DESC
             LIMIT ?3",
        )?;
        let rows = stmt
            .query_map(params![workspace_id.to_string(), me, INBOX_LIMIT], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, i64>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, bool>(9)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows.into_iter()
            .map(
                |(
                    comment_id,
                    thread_id,
                    note,
                    note_title,
                    author,
                    kind,
                    position,
                    created_at,
                    excerpt,
                    read,
                )| {
                    Ok(InboxItem {
                        comment_id,
                        thread_id,
                        note_id: crate::docs::parse_uuid(&note)?,
                        note_title,
                        author_id: author.and_then(|a| Uuid::parse_str(&a).ok()),
                        kind: if kind == "page" {
                            ThreadKind::Page
                        } else {
                            ThreadKind::Inline
                        },
                        starts_thread: position == 0,
                        created_at,
                        excerpt,
                        read,
                    })
                },
            )
            .collect()
    }

    /// Marks Inbox items as read.
    ///
    /// # Errors
    /// Fails on a database error.
    pub fn mark_inbox_read(&mut self, items: &[CommentRef]) -> Result<()> {
        let now = now_ms();
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT OR IGNORE INTO inbox_reads (note_id, comment_id, read_at)
                 VALUES (?1, ?2, ?3)",
            )?;
            for item in items {
                stmt.execute(params![item.note_id.to_string(), item.comment_id, now])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docs::doc_from_state;
    use yrs::ClientID;

    const FIXTURE: &[u8] = include_bytes!("../tests/fixtures/blocknote-comments.bin");
    const ALICE: &str = "01a1f9b0-0000-7000-8000-00000000000a";
    const BOB: &str = "01a1f9b0-0000-7000-8000-00000000000b";

    #[test]
    fn reads_threads_written_by_blocknote() {
        let doc = doc_from_state(FIXTURE, ClientID::new(1)).unwrap();
        let rows = read_comments(&doc);
        let alice = Uuid::parse_str(ALICE).unwrap();
        let bob = Uuid::parse_str(BOB).unwrap();

        // Thread order in a Y.Map is not meaningful; compare as a sorted list.
        let mut summary: Vec<_> = rows
            .iter()
            .map(|r| {
                (
                    r.excerpt.as_str(),
                    r.author_id,
                    r.kind,
                    r.position,
                    r.deleted_at.is_some(),
                    r.resolved,
                )
            })
            .collect();
        summary.sort_by_key(|s| format!("{s:?}"));
        let mut expected = vec![
            (
                "Is this the final list?",
                Some(alice),
                ThreadKind::Inline,
                0,
                false,
                false,
            ),
            (
                "Almost, add oat milk",
                Some(bob),
                ThreadKind::Inline,
                1,
                false,
                false,
            ),
            ("Done", Some(alice), ThreadKind::Inline, 2, false, false),
            (
                "Nice note overall",
                Some(bob),
                ThreadKind::Page,
                0,
                false,
                false,
            ),
            // Soft-deleted: the body is gone, the row stays.
            ("", Some(bob), ThreadKind::Page, 1, true, false),
            (
                "Fixed the heading",
                Some(alice),
                ThreadKind::Inline,
                0,
                false,
                true,
            ),
        ];
        expected.sort_by_key(|s| format!("{s:?}"));
        assert_eq!(summary, expected);
        assert!(rows.iter().all(|r| r.created_at > 1_700_000_000_000));
        let threads: std::collections::HashSet<_> = rows.iter().map(|r| &r.thread_id).collect();
        assert_eq!(threads.len(), 3);
    }

    #[test]
    fn excerpts_are_plain_and_short() {
        let body = Any::from_json(
            r#"[{"type":"paragraph","content":[{"type":"text","text":"Hello ","styles":{}},
               {"type":"text","text":"world","styles":{"bold":true}}],
               "children":[{"type":"paragraph","content":"child","children":[]}]}]"#,
        )
        .unwrap();
        assert_eq!(excerpt(Some(&body)), "Hello world child");
        let long = Any::String("é".repeat(EXCERPT_CHARS + 5).into());
        let e = excerpt(Some(&long));
        assert_eq!(e.chars().count(), EXCERPT_CHARS + 1);
        assert!(e.ends_with('…'));
        assert_eq!(excerpt(None), "");
    }
}
