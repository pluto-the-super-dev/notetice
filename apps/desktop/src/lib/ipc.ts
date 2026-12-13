// Typed wrappers around Tauri commands. Every frontend call into Rust goes through here.
// Types mirror the serde types in crates/notetice-core and apps/desktop/src-tauri/src/commands.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type Uuid = string;

export interface AppInfo {
  version: string;
  dataDir: string;
  deviceId: Uuid;
}

export interface Workspace {
  id: Uuid;
  name: string;
  syncPath: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface NoteMeta {
  id: Uuid;
  workspaceId: Uuid;
  title: string;
  folderId: Uuid | null;
  pinned: boolean;
  inInbox: boolean;
  /** Fractional index key among the notes of the same folder; `null` if never assigned. */
  order: string | null;
  /** Author's user ID; `null` for notes from before identities existed (the local user's). */
  createdBy: Uuid | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface Profile {
  userId: Uuid;
  /** `null` until the user has chosen a name. */
  name: string | null;
}

export interface Member {
  id: Uuid;
  name: string;
  isOwner: boolean;
}

export interface Folder {
  id: Uuid;
  name: string;
  /** Effective parent: `null` for top-level folders. */
  parentId: Uuid | null;
  /** Fractional index key among sibling folders; `null` if never assigned. */
  order: string | null;
  createdAt: number;
  deletedAt: number | null;
}

export type NoteFilter =
  | { kind: "all" }
  | { kind: "inbox" }
  | { kind: "pinned" }
  | { kind: "folder"; folderId: Uuid }
  | { kind: "trash" };

/** Where to put a moved item among its new siblings. */
export type Position = { kind: "first" } | { kind: "after"; id: Uuid } | { kind: "last" };

/** Absent fields are left unchanged; `folderId: null` moves the note out of its folder. */
export interface NotePatch {
  title?: string;
  folderId?: Uuid | null;
  pinned?: boolean;
  inInbox?: boolean;
}

export interface SearchHit {
  note: NoteMeta;
  /** Excerpt with matches wrapped in HIGHLIGHT_START / HIGHLIGHT_END. */
  snippet: string;
}

export const HIGHLIGHT_START = "\u0002";
export const HIGHLIGHT_END = "\u0003";

export interface Attachment {
  id: Uuid;
  workspaceId: Uuid;
  hash: string;
  name: string;
  mime: string;
  size: number;
  createdAt: number;
}

export interface ExportAttachment {
  id: Uuid;
  /** Relative target path with `/` separators. */
  path: string;
}

export interface ExportFile {
  /** Relative path with `/` separators. */
  path: string;
  contents: string;
}

/** Header carrying the document ID of a binary `apply_local_update` request. */
export const DOC_ID_HEADER = "notetice-doc-id";
export const ORIGIN_HEADER = "notetice-origin";

export function getAppInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

export function listWorkspaces(): Promise<Workspace[]> {
  return invoke<Workspace[]>("list_workspaces");
}

export function createWorkspace(name: string): Promise<Workspace> {
  return invoke<Workspace>("create_workspace", { name });
}

export function listNotes(workspaceId: Uuid, filter: NoteFilter): Promise<NoteMeta[]> {
  return invoke<NoteMeta[]>("list_notes", { workspaceId, filter });
}

export function getNote(noteId: Uuid): Promise<NoteMeta> {
  return invoke<NoteMeta>("get_note", { noteId });
}

export function createNote(
  workspaceId: Uuid,
  options: { folderId?: Uuid | null; inInbox?: boolean } = {},
): Promise<NoteMeta> {
  return invoke<NoteMeta>("create_note", {
    workspaceId,
    folderId: options.folderId ?? null,
    inInbox: options.inInbox ?? false,
  });
}

/** Full document state as a Yjs v1 update, transferred as raw bytes. */
export async function loadDoc(docId: Uuid): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer | number[]>("load_doc", { docId });
  return buf instanceof ArrayBuffer ? new Uint8Array(buf) : Uint8Array.from(buf);
}

/** Sends a Yjs v1 update from the editor as a raw binary body. */
export function applyLocalUpdate(
  docId: Uuid,
  update: Uint8Array,
  origin: string,
): Promise<NoteMeta> {
  return invoke<NoteMeta>("apply_local_update", update, {
    headers: { [DOC_ID_HEADER]: docId, [ORIGIN_HEADER]: origin },
  });
}

export function updateNoteMeta(noteId: Uuid, patch: NotePatch): Promise<NoteMeta> {
  return invoke<NoteMeta>("update_note_meta", { noteId, patch });
}

export function deleteNote(noteId: Uuid): Promise<NoteMeta> {
  return invoke<NoteMeta>("delete_note", { noteId });
}

export function restoreNote(noteId: Uuid): Promise<NoteMeta> {
  return invoke<NoteMeta>("restore_note", { noteId });
}

export function purgeNotes(workspaceId: Uuid, noteIds: Uuid[]): Promise<void> {
  return invoke<void>("purge_notes", { workspaceId, noteIds });
}

export function emptyTrash(workspaceId: Uuid): Promise<number> {
  return invoke<number>("empty_trash", { workspaceId });
}

export function listFolders(workspaceId: Uuid): Promise<Folder[]> {
  return invoke<Folder[]>("list_folders", { workspaceId });
}

export function createFolder(
  workspaceId: Uuid,
  name: string,
  parentId: Uuid | null = null,
): Promise<Folder> {
  return invoke<Folder>("create_folder", { workspaceId, name, parentId });
}

/** Moves a folder under `parentId` (`null` = top level). Refused for its own subfolders. */
export function moveFolder(
  workspaceId: Uuid,
  folderId: Uuid,
  parentId: Uuid | null,
  position: Position,
): Promise<void> {
  return invoke<void>("move_folder", { workspaceId, folderId, parentId, position });
}

/** Moves a note into `folderId` (`null` = no folder). */
export function moveNote(
  noteId: Uuid,
  folderId: Uuid | null,
  position: Position,
): Promise<NoteMeta> {
  return invoke<NoteMeta>("move_note", { noteId, folderId, position });
}

/** Copies a note (title and content) into `folderId`; returns the copy. */
export function duplicateNote(noteId: Uuid, folderId: Uuid | null): Promise<NoteMeta> {
  return invoke<NoteMeta>("duplicate_note", { noteId, folderId });
}

export function renameFolder(workspaceId: Uuid, folderId: Uuid, name: string): Promise<void> {
  return invoke<void>("rename_folder", { workspaceId, folderId, name });
}

export function deleteFolder(workspaceId: Uuid, folderId: Uuid): Promise<void> {
  return invoke<void>("delete_folder", { workspaceId, folderId });
}

export function search(workspaceId: Uuid, query: string, limit?: number): Promise<SearchHit[]> {
  return invoke<SearchHit[]>("search", { workspaceId, query, limit: limit ?? null });
}

export function getProfile(): Promise<Profile> {
  return invoke<Profile>("get_profile");
}

export function setProfile(name: string): Promise<Profile> {
  return invoke<Profile>("set_profile", { name });
}

export function listMembers(workspaceId: Uuid): Promise<Member[]> {
  return invoke<Member[]>("list_members", { workspaceId });
}

export type ThreadKind = "inline" | "page";

/** A comment by someone else that concerns the local user. */
export interface InboxItem {
  commentId: string;
  threadId: string;
  noteId: Uuid;
  noteTitle: string;
  authorId: Uuid | null;
  kind: ThreadKind;
  startsThread: boolean;
  createdAt: number;
  excerpt: string;
  read: boolean;
}

export interface CommentRef {
  noteId: Uuid;
  commentId: string;
}

export function listInbox(workspaceId: Uuid): Promise<InboxItem[]> {
  return invoke<InboxItem[]>("list_inbox", { workspaceId });
}

export function markInboxRead(items: CommentRef[]): Promise<void> {
  return invoke<void>("mark_inbox_read", { items });
}

export function getSettings(): Promise<Record<string, string>> {
  return invoke<Record<string, string>>("get_settings");
}

export function setSetting(key: string, value: string): Promise<void> {
  return invoke<void>("set_setting", { key, value });
}

/** Writes files (and copies of attachments) under an absolute directory; returns how many
 * note files were written. */
export function writeExportFiles(
  dir: string,
  files: ExportFile[],
  attachments: ExportAttachment[] = [],
): Promise<number> {
  return invoke<number>("write_export_files", { dir, files, attachments });
}

/** Stores a file inserted into a note; the contents travel as a raw binary body. */
export async function saveAttachment(workspaceId: Uuid, file: File): Promise<Attachment> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return invoke<Attachment>("save_attachment", bytes, {
    headers: {
      "notetice-workspace-id": workspaceId,
      "notetice-file-name": encodeURIComponent(file.name),
      "notetice-mime": file.type || "application/octet-stream",
    },
  });
}

export function getAttachments(ids: Uuid[]): Promise<Attachment[]> {
  return invoke<Attachment[]>("get_attachments", { ids });
}

export function onNotesChanged(
  handler: (payload: { workspaceId: Uuid }) => void,
): Promise<UnlistenFn> {
  return listen<{ workspaceId: Uuid }>("notes-changed", (event) => handler(event.payload));
}

export interface DocUpdateEvent {
  docId: Uuid;
  update: number[];
  /** The `NoteSync` instance that made the edit (see `applyLocalUpdate`). */
  origin: string;
}

/** Edits to any note made in another window (and, from Phase 3, on other devices). */
export function onDocUpdate(handler: (event: DocUpdateEvent) => void): Promise<UnlistenFn> {
  return listen<DocUpdateEvent>("doc-remote-update", (event) => handler(event.payload));
}

/** Commands from the native application menu (see src-tauri/src/menu.rs). */
export type MenuCommand = "new-note" | "new-tab" | "close-tab";

export function onMenu(handler: (command: MenuCommand) => void): Promise<UnlistenFn> {
  return listen<MenuCommand>("menu", (event) => handler(event.payload));
}

/** Splits a search snippet into plain and highlighted parts. */
export function splitSnippet(snippet: string): { text: string; match: boolean }[] {
  const parts: { text: string; match: boolean }[] = [];
  let rest = snippet;
  while (rest.length > 0) {
    const start = rest.indexOf(HIGHLIGHT_START);
    if (start === -1) {
      parts.push({ text: rest, match: false });
      break;
    }
    if (start > 0) parts.push({ text: rest.slice(0, start), match: false });
    const end = rest.indexOf(HIGHLIGHT_END, start + 1);
    const stop = end === -1 ? rest.length : end;
    parts.push({ text: rest.slice(start + 1, stop), match: true });
    rest = end === -1 ? "" : rest.slice(end + 1);
  }
  return parts.filter((p) => p.text.length > 0);
}
