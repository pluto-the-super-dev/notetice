//! Public operations on workspaces, notes, folders, and documents.

use serde::{Deserialize, Serialize};
use uuid::Uuid;
use yrs::Transact;

use crate::comments;
use crate::db::Store;
use crate::docs::{self, DocKind};
use crate::error::{Error, Result};
use crate::ids::{new_id, now_ms};
use crate::index;
use crate::meta::{self, Folder, NewNote, NoteMeta, NotePatch, Position, Workspace};

const NOTE_COLUMNS: &str = "SELECT id, workspace_id, title, folder_id, pinned, in_inbox, \
     created_at, updated_at, deleted_at, sort_order, created_by FROM notes_index";

/// Minimum time between `updated_at` bumps caused by content edits.
const TOUCH_INTERVAL_MS: i64 = 60_000;

/// Which notes to list.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "folderId", rename_all = "camelCase")]
pub enum NoteFilter {
    /// Every live note.
    All,
    /// Live notes in the Inbox.
    Inbox,
    /// Live pinned notes.
    Pinned,
    /// Live notes in a folder.
    Folder(Uuid),
    /// Deleted notes (the trash).
    Trash,
}

impl Store {
    /// Lists all workspaces, oldest first.
    ///
    /// # Errors
    /// Fails on a database error.
    pub fn list_workspaces(&self) -> Result<Vec<Workspace>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, sync_path, created_at, updated_at FROM workspaces ORDER BY created_at, id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
            ))
        })?;
        rows.map(|row| {
            let (id, name, sync_path, created_at, updated_at) = row?;
            Ok(Workspace {
                id: docs::parse_uuid(&id)?,
                name,
                sync_path,
                created_at,
                updated_at,
            })
        })
        .collect()
    }

    /// Creates a workspace and its meta document.
    ///
    /// # Errors
    /// Fails on a database error.
    pub fn create_workspace(&mut self, name: &str) -> Result<Workspace> {
        let client_id = self.client_id();
        let member = self.profile()?.name;
        let user_id = self.user_id();
        let tx = self.conn.transaction()?;
        let ws = meta::create_workspace(&tx, client_id, name, user_id)?;
        if let Some(member) = member {
            meta::mutate(&tx, client_id, ws.id, |txn, m| {
                meta::set_member(txn, m, user_id, &member, now_ms());
                Ok(((), vec![]))
            })?;
        }
        tx.commit()?;
        Ok(ws)
    }

    /// Returns the first workspace, creating one called `name` if there is none.
    ///
    /// # Errors
    /// Fails on a database error.
    pub fn ensure_default_workspace(&mut self, name: &str) -> Result<Workspace> {
        match self.list_workspaces()?.into_iter().next() {
            Some(ws) => Ok(ws),
            None => self.create_workspace(name),
        }
    }

    /// Creates an empty note. Returns its metadata; its ID is also its content document ID.
    ///
    /// # Errors
    /// Fails if the workspace does not exist or on a database error.
    pub fn create_note(
        &mut self,
        workspace_id: Uuid,
        folder_id: Option<Uuid>,
        in_inbox: bool,
    ) -> Result<NoteMeta> {
        let client_id = self.client_id();
        let user_id = self.user_id();
        let note_id = new_id();
        let now = now_ms();
        let tx = self.conn.transaction()?;
        let note = NewNote {
            title: "",
            folder_id,
            in_inbox,
            created_by: user_id,
        };
        meta::mutate(&tx, client_id, workspace_id, |txn, m| {
            let touched =
                meta::create_note(txn, m, workspace_id, note_id, &note, Position::Last, now)?;
            Ok(((), touched))
        })?;
        let empty = docs::encode_state(&docs::new_doc(client_id));
        docs::write_doc(&tx, note_id, workspace_id, DocKind::Note, &empty, now)?;
        index::set_body(&tx, note_id, "")?;
        tx.commit()?;
        self.get_note(note_id)
    }

    /// Reads a note's metadata from the index.
    ///
    /// # Errors
    /// Fails if the note does not exist.
    pub fn get_note(&self, note_id: Uuid) -> Result<NoteMeta> {
        let id = note_id.to_string();
        self.query_notes(&format!("{NOTE_COLUMNS} WHERE id = ?1"), &[&id])?
            .pop()
            .ok_or(Error::NotFound { kind: "note", id })
    }

    fn query_notes(&self, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Result<Vec<NoteMeta>> {
        struct Row {
            id: String,
            workspace_id: String,
            title: String,
            folder_id: Option<String>,
            pinned: bool,
            in_inbox: bool,
            created_at: i64,
            updated_at: i64,
            deleted_at: Option<i64>,
            order: Option<String>,
            created_by: Option<String>,
        }
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt
            .query_map(args, |r| {
                Ok(Row {
                    id: r.get(0)?,
                    workspace_id: r.get(1)?,
                    title: r.get(2)?,
                    folder_id: r.get(3)?,
                    pinned: r.get(4)?,
                    in_inbox: r.get(5)?,
                    created_at: r.get(6)?,
                    updated_at: r.get(7)?,
                    deleted_at: r.get(8)?,
                    order: r.get(9)?,
                    created_by: r.get(10)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows.into_iter()
            .map(|row| {
                Ok(NoteMeta {
                    id: docs::parse_uuid(&row.id)?,
                    workspace_id: docs::parse_uuid(&row.workspace_id)?,
                    title: row.title,
                    folder_id: row.folder_id.as_deref().map(docs::parse_uuid).transpose()?,
                    pinned: row.pinned,
                    in_inbox: row.in_inbox,
                    order: row.order,
                    created_by: row
                        .created_by
                        .as_deref()
                        .map(docs::parse_uuid)
                        .transpose()?,
                    created_at: row.created_at,
                    updated_at: row.updated_at,
                    deleted_at: row.deleted_at,
                    purged_at: None,
                })
            })
            .collect()
    }

    fn note_workspace(&self, note_id: Uuid) -> Result<Uuid> {
        let row = docs::require_doc(&self.conn, note_id)?;
        if row.kind != DocKind::Note {
            return Err(Error::NotFound {
                kind: "note",
                id: note_id.to_string(),
            });
        }
        Ok(row.workspace_id)
    }

    /// Lists notes, most recently updated first (trash: most recently deleted first).
    ///
    /// # Errors
    /// Fails on a database error.
    pub fn list_notes(&self, workspace_id: Uuid, filter: NoteFilter) -> Result<Vec<NoteMeta>> {
        let (condition, order) = match filter {
            NoteFilter::All => ("deleted_at IS NULL", "updated_at DESC"),
            NoteFilter::Inbox => ("deleted_at IS NULL AND in_inbox = 1", "updated_at DESC"),
            NoteFilter::Pinned => ("deleted_at IS NULL AND pinned = 1", "updated_at DESC"),
            NoteFilter::Folder(_) => ("deleted_at IS NULL AND folder_id = ?2", "updated_at DESC"),
            NoteFilter::Trash => ("deleted_at IS NOT NULL", "deleted_at DESC"),
        };
        let sql = format!(
            "{NOTE_COLUMNS} WHERE workspace_id = ?1 AND {condition} ORDER BY {order}, id DESC"
        );
        let ws = workspace_id.to_string();
        match filter {
            NoteFilter::Folder(folder) => {
                let folder = folder.to_string();
                self.query_notes(&sql, &[&ws, &folder])
            }
            _ => self.query_notes(&sql, &[&ws]),
        }
    }

    fn mutate_note<R>(
        &mut self,
        note_id: Uuid,
        f: impl FnOnce(&mut yrs::TransactionMut, &meta::MetaDoc, Uuid) -> Result<R>,
    ) -> Result<NoteMeta> {
        let workspace_id = self.note_workspace(note_id)?;
        let client_id = self.client_id();
        let tx = self.conn.transaction()?;
        meta::mutate(&tx, client_id, workspace_id, |txn, m| {
            f(txn, m, workspace_id)?;
            Ok(((), vec![note_id]))
        })?;
        tx.commit()?;
        self.get_note(note_id)
    }

    /// Changes a note's title, folder, pin, or Inbox state.
    ///
    /// # Errors
    /// Fails if the note does not exist or on a database error.
    pub fn update_note_meta(&mut self, note_id: Uuid, patch: &NotePatch) -> Result<NoteMeta> {
        let now = now_ms();
        self.mutate_note(note_id, |txn, m, _| {
            meta::patch_note(txn, m, note_id, patch, now)
        })
    }

    /// Moves a note to the trash (sets its tombstone).
    ///
    /// # Errors
    /// Fails if the note does not exist or on a database error.
    pub fn delete_note(&mut self, note_id: Uuid) -> Result<NoteMeta> {
        let now = now_ms();
        self.mutate_note(note_id, |txn, m, _| {
            meta::set_note_deleted(txn, m, note_id, Some(now))
        })
    }

    /// Restores a note from the trash.
    ///
    /// # Errors
    /// Fails if the note does not exist or on a database error.
    pub fn restore_note(&mut self, note_id: Uuid) -> Result<NoteMeta> {
        self.mutate_note(note_id, |txn, m, _| {
            meta::set_note_deleted(txn, m, note_id, None)
        })
    }

    /// Deletes trashed notes for good: their content, index entries and comments are removed.
    /// The tombstone stays in the meta document (with `purged_at`) so the deletion still syncs.
    /// Attachment files are left in place; another note may share them.
    ///
    /// # Errors
    /// Fails with [`Error::InvalidInput`] if a note is not in the trash, or on a database error.
    pub fn purge_notes(&mut self, note_ids: &[Uuid]) -> Result<()> {
        let now = now_ms();
        let client_id = self.client_id();
        let mut by_ws: Vec<(Uuid, Vec<Uuid>)> = Vec::new();
        for &id in note_ids {
            if self.get_note(id)?.deleted_at.is_none() {
                return Err(Error::InvalidInput(
                    "the note is not in the trash".to_owned(),
                ));
            }
            let ws = self.note_workspace(id)?;
            match by_ws.iter_mut().find(|(w, _)| *w == ws) {
                Some((_, ids)) => ids.push(id),
                None => by_ws.push((ws, vec![id])),
            }
        }
        let tx = self.conn.transaction()?;
        for (ws, ids) in by_ws {
            meta::mutate(&tx, client_id, ws, |txn, m| {
                for &id in &ids {
                    meta::set_note_purged(txn, m, id, now)?;
                }
                Ok(((), ids.clone()))
            })?;
            for id in ids {
                tx.execute("DELETE FROM docs WHERE id = ?1", [id.to_string()])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Purges every note in the workspace's trash. Returns how many were deleted.
    ///
    /// # Errors
    /// Fails on a database error.
    pub fn empty_trash(&mut self, workspace_id: Uuid) -> Result<usize> {
        let ids: Vec<Uuid> = self
            .list_notes(workspace_id, NoteFilter::Trash)?
            .into_iter()
            .map(|n| n.id)
            .collect();
        self.purge_notes(&ids)?;
        Ok(ids.len())
    }

    /// Lists live folders of a workspace, sorted by name.
    ///
    /// # Errors
    /// Fails if the workspace does not exist.
    pub fn list_folders(&self, workspace_id: Uuid) -> Result<Vec<Folder>> {
        let m = meta::load(&self.conn, self.client_id(), workspace_id)?;
        Ok(meta::live_folders(&m))
    }

    /// Creates a folder as the last child of `parent_id` (`None` = top level).
    ///
    /// # Errors
    /// Fails if the workspace or the parent folder does not exist, or on a database error.
    pub fn create_folder(
        &mut self,
        workspace_id: Uuid,
        name: &str,
        parent_id: Option<Uuid>,
    ) -> Result<Folder> {
        let client_id = self.client_id();
        let folder_id = new_id();
        let now = now_ms();
        let tx = self.conn.transaction()?;
        let order = meta::mutate(&tx, client_id, workspace_id, |txn, m| {
            let key = meta::create_folder(txn, m, folder_id, name, parent_id, now)?;
            Ok((key, vec![]))
        })?;
        tx.commit()?;
        Ok(Folder {
            id: folder_id,
            name: name.to_owned(),
            parent_id,
            order: Some(order),
            created_at: now,
            deleted_at: None,
        })
    }

    /// Renames a folder.
    ///
    /// # Errors
    /// Fails if the folder does not exist or on a database error.
    pub fn rename_folder(&mut self, workspace_id: Uuid, folder_id: Uuid, name: &str) -> Result<()> {
        let client_id = self.client_id();
        let tx = self.conn.transaction()?;
        meta::mutate(&tx, client_id, workspace_id, |txn, m| {
            meta::rename_folder(txn, m, folder_id, name)?;
            Ok(((), vec![]))
        })?;
        tx.commit()?;
        Ok(())
    }

    /// Deletes a folder (tombstone). Its notes and subfolders are kept and move to the folder's
    /// parent.
    ///
    /// # Errors
    /// Fails if the folder does not exist or on a database error.
    pub fn delete_folder(&mut self, workspace_id: Uuid, folder_id: Uuid) -> Result<()> {
        let client_id = self.client_id();
        let now = now_ms();
        let tx = self.conn.transaction()?;
        meta::mutate(&tx, client_id, workspace_id, |txn, m| {
            let moved = meta::delete_folder(txn, m, workspace_id, folder_id, now)?;
            Ok(((), moved))
        })?;
        tx.commit()?;
        Ok(())
    }

    /// Moves a folder under `parent_id` (`None` = top level) at `pos` among its new siblings.
    ///
    /// # Errors
    /// Fails if a folder does not exist, with [`Error::InvalidMove`] if `parent_id` is the
    /// folder itself or one of its subfolders, or on a database error.
    pub fn move_folder(
        &mut self,
        workspace_id: Uuid,
        folder_id: Uuid,
        parent_id: Option<Uuid>,
        pos: Position,
    ) -> Result<()> {
        let client_id = self.client_id();
        let tx = self.conn.transaction()?;
        meta::mutate(&tx, client_id, workspace_id, |txn, m| {
            meta::move_folder(txn, m, folder_id, parent_id, pos)?;
            Ok(((), vec![]))
        })?;
        tx.commit()?;
        Ok(())
    }

    /// Moves a note into `folder_id` (`None` = no folder) at `pos` among its new siblings.
    ///
    /// # Errors
    /// Fails if the note or folder does not exist, or on a database error.
    pub fn move_note(
        &mut self,
        note_id: Uuid,
        folder_id: Option<Uuid>,
        pos: Position,
    ) -> Result<NoteMeta> {
        let workspace_id = self.note_workspace(note_id)?;
        let client_id = self.client_id();
        let tx = self.conn.transaction()?;
        meta::mutate(&tx, client_id, workspace_id, |txn, m| {
            let touched = meta::move_note(txn, m, workspace_id, note_id, folder_id, pos)?;
            Ok(((), touched))
        })?;
        tx.commit()?;
        self.get_note(note_id)
    }

    /// Copies a note (title and content) into `folder_id`. The copy gets a new ID, is titled
    /// "<title> (copy)", and is placed right after the original when both share a folder,
    /// otherwise last.
    ///
    /// # Errors
    /// Fails if the note or folder does not exist, or on a database error.
    pub fn duplicate_note(&mut self, note_id: Uuid, folder_id: Option<Uuid>) -> Result<NoteMeta> {
        let source = self.get_note(note_id)?;
        let workspace_id = source.workspace_id;
        let client_id = self.client_id();
        let user_id = self.user_id();
        let copy_id = new_id();
        let now = now_ms();
        let title = if source.title.trim().is_empty() {
            String::new()
        } else {
            format!("{} (copy)", source.title)
        };
        let pos = if folder_id == source.folder_id {
            Position::After(note_id)
        } else {
            Position::Last
        };
        let tx = self.conn.transaction()?;
        let state = docs::require_doc(&tx, note_id)?.state;
        let note = NewNote {
            title: &title,
            folder_id,
            in_inbox: false,
            created_by: user_id,
        };
        meta::mutate(&tx, client_id, workspace_id, |txn, m| {
            let touched = meta::create_note(txn, m, workspace_id, copy_id, &note, pos, now)?;
            Ok(((), touched))
        })?;
        let doc = docs::doc_from_state(&state, client_id)?;
        docs::write_doc(&tx, copy_id, workspace_id, DocKind::Note, &state, now)?;
        index::set_body(&tx, copy_id, &docs::note_plain_text(&doc))?;
        // Copied comments come along but are not news.
        comments::reindex(&tx, workspace_id, copy_id, &doc)?;
        comments::mark_note_read(&tx, copy_id)?;
        index::enqueue_outbox(&tx, workspace_id, copy_id, DocKind::Note, &state, now)?;
        tx.commit()?;
        self.get_note(copy_id)
    }

    /// Returns the full state of a document, encoded as a Yjs v1 update.
    ///
    /// # Errors
    /// Fails if the document does not exist.
    pub fn load_doc(&self, doc_id: Uuid) -> Result<Vec<u8>> {
        Ok(docs::require_doc(&self.conn, doc_id)?.state)
    }

    /// Applies a Yjs v1 update produced by the editor to a note document.
    ///
    /// In one SQLite transaction: merges the update, stores the new state, refreshes the
    /// full-text index, bumps the note's `updated_at` (throttled), and queues the update in the
    /// outbox when the workspace is synced. Returns the note's metadata.
    ///
    /// # Errors
    /// Fails if the document is not a note, the update is invalid, or on a database error.
    pub fn apply_local_update(&mut self, doc_id: Uuid, update: &[u8]) -> Result<NoteMeta> {
        let client_id = self.client_id();
        let user_id = self.user_id();
        let now = now_ms();
        let tx = self.conn.transaction()?;
        let row = docs::require_doc(&tx, doc_id)?;
        if row.kind != DocKind::Note {
            return Err(Error::InvalidUpdate(
                "only note documents accept updates from the editor".to_owned(),
            ));
        }
        let doc = docs::doc_from_state(&row.state, client_id)?;
        doc.transact_mut()
            .apply_update(docs::decode_update(update)?)
            .map_err(|e| Error::InvalidUpdate(e.to_string()))?;
        docs::write_doc(
            &tx,
            doc_id,
            row.workspace_id,
            DocKind::Note,
            &docs::encode_state(&doc),
            now,
        )?;
        index::set_body(&tx, doc_id, &docs::note_plain_text(&doc))?;
        comments::reindex(&tx, row.workspace_id, doc_id, &doc)?;
        comments::mark_answered_read(&tx, doc_id, user_id)?;
        index::enqueue_outbox(&tx, row.workspace_id, doc_id, DocKind::Note, update, now)?;
        meta::mutate(&tx, client_id, row.workspace_id, |txn, m| {
            let touched = meta::touch_note(txn, m, doc_id, now, TOUCH_INTERVAL_MS)?;
            Ok(((), if touched { vec![doc_id] } else { vec![] }))
        })?;
        tx.commit()?;
        self.get_note(doc_id)
    }

    /// Rebuilds `notes_index` and `notes_fts` from the stored documents.
    ///
    /// # Errors
    /// Fails if a document cannot be decoded or on a database error.
    pub fn rebuild_index(&mut self) -> Result<()> {
        let client_id = self.client_id();
        let tx = self.conn.transaction()?;
        index::rebuild(&tx, client_id)?;
        tx.commit()?;
        Ok(())
    }
}
