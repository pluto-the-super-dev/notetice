//! The workspace meta document (DESIGN.md 5.1): notes list, titles, folders, pins, tombstones.
//!
//! The meta document is owned by Rust. Each note and folder is a nested `Y.Map` so concurrent
//! edits to different fields of the same note merge cleanly. Deleting sets `deleted_at`
//! (a tombstone); entries are never removed.
//!
//! ```text
//! Y.Doc (id = workspace_id)
//! ├── Y.Map "workspace" → { name }
//! ├── Y.Map "notes"     → note_id → Y.Map { title, folder_id, pinned, in_inbox, order,
//! │                                         created_at, updated_at, deleted_at }
//! ├── Y.Map "folders"   → folder_id → Y.Map { name, parent_id, order, created_at, deleted_at }
//! └── Y.Map "members"   → user_id → Y.Map { name, updated_at }
//! ```
//!
//! Notes also carry `created_by` (a user ID). Notes written before identities existed have none;
//! they were all made on a single-user install and count as the local user's.
//!
//! `order` is a fractional index key ([`crate::order`]) for manual ordering among siblings. It is
//! optional: entries without one sort after keyed siblings (notes by `created_at`, folders by
//! name). Folder parents form a tree; a parent that is missing or deleted counts as the root, and
//! cycles (possible after concurrent moves on two devices) are broken deterministically.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use rusqlite::Connection;
use serde::{Deserialize, Deserializer, Serialize};
use uuid::Uuid;
use yrs::ClientID;
use yrs::any::Number;
use yrs::{Any, Doc, Map, MapPrelim, MapRef, Out, ReadTxn, Transact, TransactionMut};

use crate::docs::{self, DocKind};
use crate::error::{Error, Result};
use crate::ids::{new_id, now_ms};
use crate::index;
use crate::order;

const WORKSPACE: &str = "workspace";
const NOTES: &str = "notes";
const FOLDERS: &str = "folders";
const MEMBERS: &str = "members";

/// A note's metadata as stored in the meta document (and mirrored in `notes_index`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    /// Note ID (= its content document ID).
    pub id: Uuid,
    /// Workspace the note belongs to.
    pub workspace_id: Uuid,
    /// Title, edited separately from the content.
    pub title: String,
    /// Folder, if any. A folder that is missing or deleted is treated as no folder.
    pub folder_id: Option<Uuid>,
    /// Pinned notes are shown first and in the quick window.
    pub pinned: bool,
    /// Captured but not yet sorted.
    pub in_inbox: bool,
    /// Fractional index key among the notes of the same folder, if one was ever assigned.
    pub order: Option<String>,
    /// User who created the note; `None` for notes from before identities existed.
    pub created_by: Option<Uuid>,
    /// Unix ms.
    pub created_at: i64,
    /// Unix ms; for display only.
    pub updated_at: i64,
    /// Tombstone (unix ms). `Some` means the note is in the trash.
    pub deleted_at: Option<i64>,
    /// Set when the note was deleted permanently from the trash (unix ms). The tombstone stays
    /// so the deletion syncs, but the content and every index entry are gone.
    pub purged_at: Option<i64>,
}

/// A folder from the meta document.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    /// Folder ID.
    pub id: Uuid,
    /// Display name.
    pub name: String,
    /// Parent folder. Listing returns the effective parent: `None` when the stored parent is
    /// missing or deleted, or when a cycle had to be broken.
    pub parent_id: Option<Uuid>,
    /// Fractional index key among sibling folders, if one was ever assigned.
    pub order: Option<String>,
    /// Unix ms.
    pub created_at: i64,
    /// Tombstone (unix ms).
    pub deleted_at: Option<i64>,
}

/// A person who has written in a workspace (their name as they chose it).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    /// User ID.
    pub id: Uuid,
    /// Display name.
    pub name: String,
    /// Created the workspace. Roles proper wait for sync (Phase 3).
    pub is_owner: bool,
}

/// A workspace row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    /// Workspace ID (= its meta document ID).
    pub id: Uuid,
    /// Display name (cached from the meta document).
    pub name: String,
    /// Sync folder, if sync is enabled.
    pub sync_path: Option<String>,
    /// Unix ms.
    pub created_at: i64,
    /// Unix ms.
    pub updated_at: i64,
}

/// A partial update of a note's metadata. Absent fields are left unchanged.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotePatch {
    /// New title.
    pub title: Option<String>,
    /// `Some(None)` moves the note out of any folder.
    #[serde(default, deserialize_with = "double_option")]
    pub folder_id: Option<Option<Uuid>>,
    /// Pin or unpin.
    pub pinned: Option<bool>,
    /// Put into or take out of the Inbox.
    pub in_inbox: Option<bool>,
}

fn double_option<'de, D, T>(d: D) -> std::result::Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// Root maps of an opened meta document.
pub(crate) struct MetaDoc {
    pub doc: Doc,
    pub workspace: MapRef,
    pub notes: MapRef,
    pub folders: MapRef,
    pub members: MapRef,
}

impl MetaDoc {
    pub fn open(state: &[u8], client_id: ClientID) -> Result<Self> {
        let doc = docs::doc_from_state(state, client_id)?;
        let workspace = doc.get_or_insert_map(WORKSPACE);
        let notes = doc.get_or_insert_map(NOTES);
        let folders = doc.get_or_insert_map(FOLDERS);
        let members = doc.get_or_insert_map(MEMBERS);
        Ok(Self {
            doc,
            workspace,
            notes,
            folders,
            members,
        })
    }
}

fn int(v: i64) -> Any {
    Any::Number(Number::Int(v))
}

fn opt_int(v: Option<i64>) -> Any {
    v.map_or(Any::Null, int)
}

fn opt_id(v: Option<Uuid>) -> Any {
    v.map_or(Any::Null, |id| Any::String(Arc::from(id.to_string())))
}

fn get_any<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> Option<Any> {
    match map.get(txn, key) {
        Some(Out::Any(a)) => Some(a),
        _ => None,
    }
}

fn get_str<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> Option<String> {
    match get_any(map, txn, key) {
        Some(Any::String(s)) => Some(s.to_string()),
        _ => None,
    }
}

fn get_int<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> Option<i64> {
    match get_any(map, txn, key) {
        Some(Any::Number(Number::Int(i))) => Some(i),
        // Yjs in JS writes every number as a float.
        #[allow(clippy::cast_possible_truncation)]
        Some(Any::Number(Number::Float(f))) => Some(f as i64),
        _ => None,
    }
}

fn get_bool<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> bool {
    matches!(get_any(map, txn, key), Some(Any::Bool(true)))
}

fn get_id<T: ReadTxn>(map: &MapRef, txn: &T, key: &str) -> Option<Uuid> {
    get_str(map, txn, key).and_then(|s| Uuid::parse_str(&s).ok())
}

fn get_order<T: ReadTxn>(map: &MapRef, txn: &T) -> Option<String> {
    get_str(map, txn, "order").filter(|k| order::is_valid(k))
}

fn child_map<T: ReadTxn>(parent: &MapRef, txn: &T, key: &str) -> Option<MapRef> {
    match parent.get(txn, key) {
        Some(Out::YMap(m)) => Some(m),
        _ => None,
    }
}

fn read_note<T: ReadTxn>(
    notes: &MapRef,
    txn: &T,
    workspace_id: Uuid,
    note_id: Uuid,
) -> Option<NoteMeta> {
    let m = child_map(notes, txn, &note_id.to_string())?;
    Some(NoteMeta {
        id: note_id,
        workspace_id,
        title: get_str(&m, txn, "title").unwrap_or_default(),
        folder_id: get_id(&m, txn, "folder_id"),
        pinned: get_bool(&m, txn, "pinned"),
        in_inbox: get_bool(&m, txn, "in_inbox"),
        order: get_order(&m, txn),
        created_by: get_id(&m, txn, "created_by"),
        created_at: get_int(&m, txn, "created_at").unwrap_or(0),
        updated_at: get_int(&m, txn, "updated_at").unwrap_or(0),
        deleted_at: get_int(&m, txn, "deleted_at"),
        purged_at: get_int(&m, txn, "purged_at"),
    })
}

/// Reads every note in a meta document.
pub(crate) fn all_notes(meta: &MetaDoc, workspace_id: Uuid) -> Vec<NoteMeta> {
    notes_in(&meta.notes, &meta.doc.transact(), workspace_id)
}

fn notes_in<T: ReadTxn>(notes: &MapRef, txn: &T, workspace_id: Uuid) -> Vec<NoteMeta> {
    let keys: Vec<String> = notes.keys(txn).map(str::to_owned).collect();
    keys.iter()
        .filter_map(|k| Uuid::parse_str(k).ok())
        .filter_map(|id| read_note(notes, txn, workspace_id, id))
        .collect()
}

fn folders_in<T: ReadTxn>(folders: &MapRef, txn: &T) -> Vec<Folder> {
    let keys: Vec<String> = folders.keys(txn).map(str::to_owned).collect();
    keys.iter()
        .filter_map(|k| {
            let id = Uuid::parse_str(k).ok()?;
            let m = child_map(folders, txn, k)?;
            Some(Folder {
                id,
                name: get_str(&m, txn, "name").unwrap_or_default(),
                parent_id: get_id(&m, txn, "parent_id"),
                order: get_order(&m, txn),
                created_at: get_int(&m, txn, "created_at").unwrap_or(0),
                deleted_at: get_int(&m, txn, "deleted_at"),
            })
        })
        .collect()
}

fn note_map(notes: &MapRef, txn: &TransactionMut, note_id: Uuid) -> Result<MapRef> {
    child_map(notes, txn, &note_id.to_string()).ok_or_else(|| Error::NotFound {
        kind: "note",
        id: note_id.to_string(),
    })
}

fn folder_map(folders: &MapRef, txn: &TransactionMut, folder_id: Uuid) -> Result<MapRef> {
    child_map(folders, txn, &folder_id.to_string()).ok_or_else(|| Error::NotFound {
        kind: "folder",
        id: folder_id.to_string(),
    })
}

/// Applies `f` to the meta document of `workspace_id` inside the caller's SQLite transaction,
/// then persists the new state, reindexes the notes `f` reports as touched, and queues the
/// update in the outbox when the workspace is synced.
pub(crate) fn mutate<R>(
    conn: &Connection,
    client_id: ClientID,
    workspace_id: Uuid,
    f: impl FnOnce(&mut TransactionMut, &MetaDoc) -> Result<(R, Vec<Uuid>)>,
) -> Result<R> {
    let row = docs::require_doc(conn, workspace_id)?;
    if row.kind != DocKind::Meta {
        return Err(Error::NotFound {
            kind: "workspace",
            id: workspace_id.to_string(),
        });
    }
    let meta = MetaDoc::open(&row.state, client_id)?;
    let (result, touched, update) = {
        let mut txn = meta.doc.transact_mut();
        let (result, touched) = f(&mut txn, &meta)?;
        (result, touched, txn.encode_update_v1())
    };
    // An empty Yjs update (no structs, empty delete set) means `f` changed nothing.
    if update.as_slice() == [0, 0] {
        return Ok(result);
    }
    let now = now_ms();
    docs::write_doc(
        conn,
        workspace_id,
        workspace_id,
        DocKind::Meta,
        &docs::encode_state(&meta.doc),
        now,
    )?;
    {
        let txn = meta.doc.transact();
        for id in touched {
            if let Some(note) = read_note(&meta.notes, &txn, workspace_id, id) {
                index::upsert_note(conn, &note)?;
            }
        }
    }
    index::enqueue_outbox(
        conn,
        workspace_id,
        workspace_id,
        DocKind::Meta,
        &update,
        now,
    )?;
    Ok(result)
}

/// Reads and opens the meta document of a workspace.
pub(crate) fn load(conn: &Connection, client_id: ClientID, workspace_id: Uuid) -> Result<MetaDoc> {
    let row = docs::require_doc(conn, workspace_id)?;
    MetaDoc::open(&row.state, client_id)
}

pub(crate) fn create_workspace(
    conn: &Connection,
    client_id: ClientID,
    name: &str,
    created_by: Uuid,
) -> Result<Workspace> {
    let id = new_id();
    let now = now_ms();
    conn.execute(
        "INSERT INTO workspaces (id, name, sync_path, created_at, updated_at)
         VALUES (?1, ?2, NULL, ?3, ?3)",
        rusqlite::params![id.to_string(), name, now],
    )?;
    let meta = MetaDoc::open(&[], client_id)?;
    {
        let mut txn = meta.doc.transact_mut();
        meta.workspace.insert(&mut txn, "name", name);
        meta.workspace
            .insert(&mut txn, "created_by", created_by.to_string());
    }
    docs::write_doc(
        conn,
        id,
        id,
        DocKind::Meta,
        &docs::encode_state(&meta.doc),
        now,
    )?;
    Ok(Workspace {
        id,
        name: name.to_owned(),
        sync_path: None,
        created_at: now,
        updated_at: now,
    })
}

/// Fields of a new note entry.
pub(crate) struct NewNote<'a> {
    pub title: &'a str,
    pub folder_id: Option<Uuid>,
    pub in_inbox: bool,
    pub created_by: Uuid,
}

/// Creates a note entry at `pos` in its folder. Returns every note whose metadata changed,
/// including the new one.
pub(crate) fn create_note(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    workspace_id: Uuid,
    note_id: Uuid,
    note: &NewNote<'_>,
    pos: Position,
    now: i64,
) -> Result<Vec<Uuid>> {
    require_live_folder(txn, meta, note.folder_id)?;
    let (key, mut touched) = place_note(txn, meta, workspace_id, note_id, note.folder_id, pos)?;
    let entry = MapPrelim::from([
        ("title", Any::from(note.title)),
        ("folder_id", opt_id(note.folder_id)),
        ("pinned", Any::Bool(false)),
        ("in_inbox", Any::Bool(note.in_inbox)),
        ("order", Any::from(key.as_str())),
        ("created_by", opt_id(Some(note.created_by))),
        ("created_at", int(now)),
        ("updated_at", int(now)),
        ("deleted_at", Any::Null),
    ]);
    meta.notes.insert(txn, note_id.to_string(), entry);
    touched.push(note_id);
    Ok(touched)
}

pub(crate) fn patch_note(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    note_id: Uuid,
    patch: &NotePatch,
    now: i64,
) -> Result<()> {
    let m = note_map(&meta.notes, txn, note_id)?;
    if let Some(title) = &patch.title {
        m.insert(txn, "title", title.as_str());
    }
    if let Some(folder_id) = patch.folder_id {
        m.insert(txn, "folder_id", opt_id(folder_id));
    }
    if let Some(pinned) = patch.pinned {
        m.insert(txn, "pinned", pinned);
    }
    if let Some(in_inbox) = patch.in_inbox {
        m.insert(txn, "in_inbox", in_inbox);
    }
    m.insert(txn, "updated_at", int(now));
    Ok(())
}

pub(crate) fn set_note_deleted(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    note_id: Uuid,
    deleted_at: Option<i64>,
) -> Result<()> {
    let m = note_map(&meta.notes, txn, note_id)?;
    m.insert(txn, "deleted_at", opt_int(deleted_at));
    Ok(())
}

pub(crate) fn set_note_purged(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    note_id: Uuid,
    purged_at: i64,
) -> Result<()> {
    let m = note_map(&meta.notes, txn, note_id)?;
    m.insert(txn, "purged_at", opt_int(Some(purged_at)));
    Ok(())
}

/// Bumps `updated_at` unless it was bumped less than `min_interval_ms` ago.
///
/// Throttled because every write to the meta document is synced and kept in its history.
pub(crate) fn touch_note(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    note_id: Uuid,
    now: i64,
    min_interval_ms: i64,
) -> Result<bool> {
    let m = note_map(&meta.notes, txn, note_id)?;
    let last = get_int(&m, txn, "updated_at").unwrap_or(0);
    if now - last < min_interval_ms {
        return Ok(false);
    }
    m.insert(txn, "updated_at", int(now));
    Ok(true)
}

/// Creates a folder as the last child of `parent`. Returns its order key.
pub(crate) fn create_folder(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    folder_id: Uuid,
    name: &str,
    parent_id: Option<Uuid>,
    now: i64,
) -> Result<String> {
    require_live_folder(txn, meta, parent_id)?;
    let pairs: Vec<(Uuid, Option<String>)> = live_folders_in(&meta.folders, txn)
        .into_iter()
        .filter(|f| f.parent_id == parent_id)
        .map(|f| (f.id, f.order))
        .collect();
    let (key, assigned) = place(&pairs, Position::Last);
    for (id, k) in assigned {
        folder_map(&meta.folders, txn, id)?.insert(txn, "order", k);
    }
    let entry = MapPrelim::from([
        ("name", Any::from(name)),
        ("parent_id", opt_id(parent_id)),
        ("order", Any::from(key.as_str())),
        ("created_at", int(now)),
        ("deleted_at", Any::Null),
    ]);
    meta.folders.insert(txn, folder_id.to_string(), entry);
    Ok(key)
}

pub(crate) fn rename_folder(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    folder_id: Uuid,
    name: &str,
) -> Result<()> {
    folder_map(&meta.folders, txn, folder_id)?.insert(txn, "name", name);
    Ok(())
}

/// Tombstones a folder. Its live subfolders and notes move to the folder's own parent.
/// Returns the moved notes.
pub(crate) fn delete_folder(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    workspace_id: Uuid,
    folder_id: Uuid,
    now: i64,
) -> Result<Vec<Uuid>> {
    let target = folder_map(&meta.folders, txn, folder_id)?;
    // Read the tree before the tombstone: afterwards the children would count as top level.
    let live = live_folders_in(&meta.folders, txn);
    let parent = live
        .iter()
        .find(|f| f.id == folder_id)
        .and_then(|f| f.parent_id);
    target.insert(txn, "deleted_at", int(now));
    for child in live.iter().filter(|f| f.parent_id == Some(folder_id)) {
        folder_map(&meta.folders, txn, child.id)?.insert(txn, "parent_id", opt_id(parent));
    }
    let mut moved = Vec::new();
    for note in notes_in(&meta.notes, txn, workspace_id) {
        if note.folder_id == Some(folder_id) && note.deleted_at.is_none() {
            note_map(&meta.notes, txn, note.id)?.insert(txn, "folder_id", opt_id(parent));
            moved.push(note.id);
        }
    }
    Ok(moved)
}

/// Where to put an item among its new siblings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "id", rename_all = "camelCase")]
pub enum Position {
    /// Before every sibling.
    First,
    /// Right after this sibling (falls back to `Last` if it is not a sibling).
    After(Uuid),
    /// After every sibling.
    Last,
}

fn cmp_order(a: Option<&String>, b: Option<&String>) -> Ordering {
    match (a, b) {
        (Some(a), Some(b)) => a.cmp(b),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

/// Display order of sibling notes: by key, then unkeyed ones oldest first.
pub(crate) fn cmp_notes(a: &NoteMeta, b: &NoteMeta) -> Ordering {
    cmp_order(a.order.as_ref(), b.order.as_ref())
        .then(a.created_at.cmp(&b.created_at))
        .then(a.id.cmp(&b.id))
}

/// Display order of sibling folders: by key, then unkeyed ones by name.
pub(crate) fn cmp_folders(a: &Folder, b: &Folder) -> Ordering {
    cmp_order(a.order.as_ref(), b.order.as_ref())
        .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        .then(a.id.cmp(&b.id))
}

/// Replaces stored parents with effective ones: missing/deleted parents become the root, and
/// each parent cycle is cut at its smallest folder ID. Deterministic for a given state.
fn resolve_parents(folders: &mut [Folder]) {
    let live: HashSet<Uuid> = folders.iter().map(|f| f.id).collect();
    for f in folders.iter_mut() {
        if f.parent_id.is_some_and(|p| p == f.id || !live.contains(&p)) {
            f.parent_id = None;
        }
    }
    let mut starts: Vec<Uuid> = live.into_iter().collect();
    starts.sort_unstable();
    loop {
        let parent: HashMap<Uuid, Uuid> = folders
            .iter()
            .filter_map(|f| f.parent_id.map(|p| (f.id, p)))
            .collect();
        let mut cut = None;
        'search: for &start in &starts {
            let mut chain = vec![start];
            let mut cur = start;
            while let Some(&p) = parent.get(&cur) {
                if let Some(pos) = chain.iter().position(|&x| x == p) {
                    cut = chain[pos..].iter().min().copied();
                    break 'search;
                }
                chain.push(p);
                cur = p;
            }
        }
        let Some(id) = cut else { break };
        if let Some(f) = folders.iter_mut().find(|f| f.id == id) {
            f.parent_id = None;
        }
    }
}

fn live_folders_in<T: ReadTxn>(folders: &MapRef, txn: &T) -> Vec<Folder> {
    let mut live: Vec<Folder> = folders_in(folders, txn)
        .into_iter()
        .filter(|f| f.deleted_at.is_none())
        .collect();
    resolve_parents(&mut live);
    live.sort_by(cmp_folders);
    live
}

/// Live folders of a workspace with effective parents, in display order among siblings.
pub(crate) fn live_folders(meta: &MetaDoc) -> Vec<Folder> {
    live_folders_in(&meta.folders, &meta.doc.transact())
}

/// Computes the key for an item placed at `pos` among `siblings` (in display order, without
/// the item itself). Siblings that have no key yet get one first, so the requested position is
/// stable; those assignments are returned too.
pub(crate) fn place(
    siblings: &[(Uuid, Option<String>)],
    pos: Position,
) -> (String, Vec<(Uuid, String)>) {
    let mut assigned = Vec::new();
    let mut keys: Vec<(Uuid, String)> = Vec::with_capacity(siblings.len());
    for (id, key) in siblings {
        let key = match key {
            Some(k) => k.clone(),
            None => {
                let k = order::key_between(keys.last().map(|(_, k)| k.as_str()), None);
                assigned.push((*id, k.clone()));
                k
            }
        };
        keys.push((*id, key));
    }
    let index = match pos {
        Position::First => 0,
        Position::Last => keys.len(),
        Position::After(after) => keys
            .iter()
            .position(|(id, _)| *id == after)
            .map_or(keys.len(), |i| i + 1),
    };
    let prev = index.checked_sub(1).and_then(|i| keys.get(i));
    let next = keys.get(index);
    let key = order::key_between(prev.map(|(_, k)| k.as_str()), next.map(|(_, k)| k.as_str()));
    (key, assigned)
}

/// Effective folder of a note: `None` when its folder is missing or deleted.
fn effective_folder(note: &NoteMeta, live: &HashSet<Uuid>) -> Option<Uuid> {
    note.folder_id.filter(|f| live.contains(f))
}

/// Writes keys for a note placed at `pos` in `folder`. Returns the key and the notes whose
/// metadata changed (other than `note_id`).
fn place_note(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    workspace_id: Uuid,
    note_id: Uuid,
    folder: Option<Uuid>,
    pos: Position,
) -> Result<(String, Vec<Uuid>)> {
    let live: HashSet<Uuid> = live_folders_in(&meta.folders, txn)
        .iter()
        .map(|f| f.id)
        .collect();
    let mut siblings: Vec<NoteMeta> = notes_in(&meta.notes, txn, workspace_id)
        .into_iter()
        .filter(|n| {
            n.id != note_id && n.deleted_at.is_none() && effective_folder(n, &live) == folder
        })
        .collect();
    siblings.sort_by(cmp_notes);
    let pairs: Vec<(Uuid, Option<String>)> =
        siblings.into_iter().map(|n| (n.id, n.order)).collect();
    let (key, assigned) = place(&pairs, pos);
    let mut touched = Vec::with_capacity(assigned.len());
    for (id, k) in assigned {
        note_map(&meta.notes, txn, id)?.insert(txn, "order", k);
        touched.push(id);
    }
    Ok((key, touched))
}

/// Moves a note into `folder` (`None` = no folder) at `pos`. Returns every note whose metadata
/// changed, including `note_id`.
pub(crate) fn move_note(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    workspace_id: Uuid,
    note_id: Uuid,
    folder: Option<Uuid>,
    pos: Position,
) -> Result<Vec<Uuid>> {
    note_map(&meta.notes, txn, note_id)?;
    require_live_folder(txn, meta, folder)?;
    let (key, mut touched) = place_note(txn, meta, workspace_id, note_id, folder, pos)?;
    let m = note_map(&meta.notes, txn, note_id)?;
    m.insert(txn, "folder_id", opt_id(folder));
    m.insert(txn, "order", key);
    touched.push(note_id);
    Ok(touched)
}

fn require_live_folder(txn: &TransactionMut, meta: &MetaDoc, folder: Option<Uuid>) -> Result<()> {
    match folder {
        Some(id)
            if !live_folders_in(&meta.folders, txn)
                .iter()
                .any(|f| f.id == id) =>
        {
            Err(Error::NotFound {
                kind: "folder",
                id: id.to_string(),
            })
        }
        _ => Ok(()),
    }
}

/// Moves a folder under `parent` (`None` = top level) at `pos`.
///
/// Fails with [`Error::InvalidMove`] when `parent` is the folder itself or one of its
/// descendants.
pub(crate) fn move_folder(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    folder_id: Uuid,
    parent: Option<Uuid>,
    pos: Position,
) -> Result<()> {
    let live = live_folders_in(&meta.folders, txn);
    if !live.iter().any(|f| f.id == folder_id) {
        return Err(Error::NotFound {
            kind: "folder",
            id: folder_id.to_string(),
        });
    }
    require_live_folder(txn, meta, parent)?;
    let parents: HashMap<Uuid, Option<Uuid>> = live.iter().map(|f| (f.id, f.parent_id)).collect();
    let mut cur = parent;
    while let Some(id) = cur {
        if id == folder_id {
            return Err(Error::InvalidMove(
                "a folder cannot be moved into itself or one of its subfolders".to_owned(),
            ));
        }
        cur = parents.get(&id).copied().flatten();
    }
    let pairs: Vec<(Uuid, Option<String>)> = live
        .into_iter()
        .filter(|f| f.id != folder_id && f.parent_id == parent)
        .map(|f| (f.id, f.order))
        .collect();
    let (key, assigned) = place(&pairs, pos);
    for (id, k) in assigned {
        folder_map(&meta.folders, txn, id)?.insert(txn, "order", k);
    }
    let m = folder_map(&meta.folders, txn, folder_id)?;
    m.insert(txn, "parent_id", opt_id(parent));
    m.insert(txn, "order", key);
    Ok(())
}

/// Records (or renames) a member of the workspace. Writes nothing if the name is unchanged.
pub(crate) fn set_member(
    txn: &mut TransactionMut,
    meta: &MetaDoc,
    user_id: Uuid,
    name: &str,
    now: i64,
) {
    let key = user_id.to_string();
    if let Some(m) = child_map(&meta.members, txn, &key) {
        if get_str(&m, txn, "name").as_deref() != Some(name) {
            m.insert(txn, "name", name);
            m.insert(txn, "updated_at", int(now));
        }
        return;
    }
    let entry = MapPrelim::from([("name", Any::from(name)), ("updated_at", int(now))]);
    meta.members.insert(txn, key, entry);
}

/// Members of a workspace, sorted by name.
pub(crate) fn members(meta: &MetaDoc) -> Vec<Member> {
    let txn = meta.doc.transact();
    let keys: Vec<String> = meta.members.keys(&txn).map(str::to_owned).collect();
    let mut members: Vec<Member> = keys
        .iter()
        .filter_map(|k| {
            let id = Uuid::parse_str(k).ok()?;
            let m = child_map(&meta.members, &txn, k)?;
            Some(Member {
                id,
                name: get_str(&m, &txn, "name").unwrap_or_default(),
                is_owner: false,
            })
        })
        .collect();
    members.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then(a.id.cmp(&b.id))
    });
    members
}

/// Who created the workspace. Workspaces from before this was recorded were all made by the
/// only user of the installation, so the caller falls back to the local user.
pub(crate) fn owner(meta: &MetaDoc) -> Option<Uuid> {
    get_id(&meta.workspace, &meta.doc.transact(), "created_by")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_deserializes_absent_null_and_value() {
        let p: NotePatch = serde_json_like(r#"{"title":"x"}"#);
        assert_eq!(p.folder_id, None);
        let p: NotePatch = serde_json_like(r#"{"folderId":null}"#);
        assert_eq!(p.folder_id, Some(None));
        let id = new_id();
        let p: NotePatch = serde_json_like(&format!(r#"{{"folderId":"{id}"}}"#));
        assert_eq!(p.folder_id, Some(Some(id)));
    }

    #[test]
    fn position_deserializes_from_the_frontend_shape() {
        let id = new_id();
        let p: Position = serde_json_like(&format!(r#"{{"kind":"after","id":"{id}"}}"#));
        assert_eq!(p, Position::After(id));
        let p: Position = serde_json_like(r#"{"kind":"first"}"#);
        assert_eq!(p, Position::First);
        let p: Position = serde_json_like(r#"{"kind":"last"}"#);
        assert_eq!(p, Position::Last);
    }

    fn folder(id: Uuid, parent: Option<Uuid>) -> Folder {
        Folder {
            id,
            name: String::new(),
            parent_id: parent,
            order: None,
            created_at: 0,
            deleted_at: None,
        }
    }

    #[test]
    fn missing_parents_and_cycles_resolve_to_the_root() {
        let [a, b, c, d] = [new_id(), new_id(), new_id(), new_id()];
        let gone = new_id();
        // a → b → c → a is a cycle; d points at a folder that does not exist.
        let mut folders = vec![
            folder(a, Some(b)),
            folder(b, Some(c)),
            folder(c, Some(a)),
            folder(d, Some(gone)),
        ];
        resolve_parents(&mut folders);
        let parent = |id| folders.iter().find(|f| f.id == id).unwrap().parent_id;
        assert_eq!(
            parent(a),
            None,
            "the smallest ID in the cycle becomes top level"
        );
        assert_eq!(parent(b), Some(c));
        assert_eq!(parent(c), Some(a));
        assert_eq!(parent(d), None);
    }

    #[test]
    fn placing_assigns_keys_to_unkeyed_siblings() {
        let [a, b, c] = [new_id(), new_id(), new_id()];
        let siblings = vec![(a, Some("V".to_owned())), (b, None), (c, None)];
        let (key, assigned) = place(&siblings, Position::After(b));
        assert_eq!(assigned.len(), 2);
        let kb = &assigned[0].1;
        let kc = &assigned[1].1;
        assert!("V" < kb.as_str() && kb < kc);
        assert!(kb < &key && &key < kc);
        let (first, _) = place(&siblings, Position::First);
        assert!(first.as_str() < "V");
        let (last, _) = place(&siblings, Position::After(new_id()));
        assert!(&last > kc, "unknown sibling falls back to last");
    }

    /// Two devices move folders into each other concurrently; after merging both see the same
    /// acyclic tree.
    #[test]
    fn concurrent_moves_that_form_a_cycle_converge() {
        let base = MetaDoc::open(&[], ClientID::new(1)).unwrap();
        let (x, y) = (new_id(), new_id());
        {
            let mut txn = base.doc.transact_mut();
            create_folder(&mut txn, &base, x, "x", None, 0).unwrap();
            create_folder(&mut txn, &base, y, "y", None, 0).unwrap();
        }
        let state = docs::encode_state(&base.doc);
        let one = MetaDoc::open(&state, ClientID::new(2)).unwrap();
        let two = MetaDoc::open(&state, ClientID::new(3)).unwrap();
        move_folder(
            &mut one.doc.transact_mut(),
            &one,
            x,
            Some(y),
            Position::Last,
        )
        .unwrap();
        move_folder(
            &mut two.doc.transact_mut(),
            &two,
            y,
            Some(x),
            Position::Last,
        )
        .unwrap();
        let from_one = docs::encode_state(&one.doc);
        let from_two = docs::encode_state(&two.doc);
        two.doc
            .transact_mut()
            .apply_update(docs::decode_update(&from_one).unwrap())
            .unwrap();
        one.doc
            .transact_mut()
            .apply_update(docs::decode_update(&from_two).unwrap())
            .unwrap();
        let tree_one = live_folders(&one);
        assert_eq!(tree_one, live_folders(&two));
        let roots = tree_one.iter().filter(|f| f.parent_id.is_none()).count();
        assert_eq!(roots, 1);
    }

    #[test]
    fn folders_cannot_move_into_their_descendants() {
        let meta = MetaDoc::open(&[], ClientID::new(1)).unwrap();
        let (a, b) = (new_id(), new_id());
        let mut txn = meta.doc.transact_mut();
        create_folder(&mut txn, &meta, a, "a", None, 0).unwrap();
        create_folder(&mut txn, &meta, b, "b", Some(a), 0).unwrap();
        for target in [a, b] {
            assert!(matches!(
                move_folder(&mut txn, &meta, a, Some(target), Position::Last),
                Err(Error::InvalidMove(_))
            ));
        }
    }

    fn serde_json_like<T: for<'de> Deserialize<'de>>(s: &str) -> T {
        serde_json::from_str(s).unwrap()
    }
}
