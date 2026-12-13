import {
  ClipboardPaste,
  Copy,
  CopyPlus,
  FilePlus,
  FolderPlus,
  PanelTop,
  Pencil,
  Pin,
  PinOff,
  Scissors,
  Trash2,
} from "lucide-react";
import type { Folder, NoteMeta, Uuid } from "../lib/ipc";
import type { ItemRef, Move } from "../lib/tree";
import type { MenuEntry } from "./ContextMenu";

export const IS_MAC = navigator.platform.toLowerCase().includes("mac");
export const MOD = IS_MAC ? "⌘" : "Ctrl+";

export interface Clipboard {
  mode: "cut" | "copy";
  item: ItemRef;
}

/** Everything the sidebar can do to notes and folders; implemented by MainWindow. */
export interface NoteActions {
  open: (noteId: Uuid, inNewTab: boolean) => void;
  createNote: (folderId: Uuid | null) => void;
  createFolder: (parentId: Uuid | null, name: string) => void;
  renameFolder: (id: Uuid, name: string) => void;
  deleteFolder: (id: Uuid) => void;
  move: (move: Move) => void;
  duplicate: (noteId: Uuid) => void;
  togglePin: (note: NoteMeta) => void;
  trash: (noteId: Uuid) => void;
  cut: (item: ItemRef) => void;
  /** Only notes can be copied (a copy duplicates the note). */
  copy: (item: ItemRef) => void;
  paste: (folderId: Uuid | null) => void;
  clipboard: Clipboard | null;
}

const ICON = 16;

export function noteMenu(note: NoteMeta, actions: NoteActions): MenuEntry[] {
  const ref: ItemRef = { kind: "note", id: note.id };
  return [
    {
      label: "Open in new tab",
      icon: <PanelTop size={ICON} aria-hidden="true" />,
      hint: `${MOD}Click`,
      onSelect: () => actions.open(note.id, true),
    },
    "separator",
    {
      label: note.pinned ? "Unpin" : "Pin",
      icon: note.pinned ? (
        <PinOff size={ICON} aria-hidden="true" />
      ) : (
        <Pin size={ICON} aria-hidden="true" />
      ),
      onSelect: () => actions.togglePin(note),
    },
    {
      label: "Duplicate",
      icon: <CopyPlus size={ICON} aria-hidden="true" />,
      onSelect: () => actions.duplicate(note.id),
    },
    {
      label: "Cut",
      icon: <Scissors size={ICON} aria-hidden="true" />,
      hint: `${MOD}X`,
      onSelect: () => actions.cut(ref),
    },
    {
      label: "Copy",
      icon: <Copy size={ICON} aria-hidden="true" />,
      hint: `${MOD}C`,
      onSelect: () => actions.copy(ref),
    },
    "separator",
    {
      label: "Move to Trash",
      icon: <Trash2 size={ICON} aria-hidden="true" />,
      danger: true,
      onSelect: () => actions.trash(note.id),
    },
  ];
}

export function folderMenu(
  folder: Folder,
  actions: NoteActions,
  ui: { rename: () => void; addSubfolder: () => void },
): MenuEntry[] {
  return [
    {
      label: "New note",
      icon: <FilePlus size={ICON} aria-hidden="true" />,
      onSelect: () => actions.createNote(folder.id),
    },
    {
      label: "New subfolder",
      icon: <FolderPlus size={ICON} aria-hidden="true" />,
      onSelect: ui.addSubfolder,
    },
    {
      label: "Rename",
      icon: <Pencil size={ICON} aria-hidden="true" />,
      hint: "F2",
      onSelect: ui.rename,
    },
    "separator",
    {
      label: "Cut",
      icon: <Scissors size={ICON} aria-hidden="true" />,
      hint: `${MOD}X`,
      onSelect: () => actions.cut({ kind: "folder", id: folder.id }),
    },
    pasteItem(actions, folder.id),
    "separator",
    {
      label: "Delete folder",
      icon: <Trash2 size={ICON} aria-hidden="true" />,
      danger: true,
      onSelect: () => actions.deleteFolder(folder.id),
    },
  ];
}

export function pasteItem(actions: NoteActions, folderId: Uuid | null): MenuEntry {
  return {
    label: "Paste here",
    icon: <ClipboardPaste size={ICON} aria-hidden="true" />,
    hint: `${MOD}V`,
    disabled: actions.clipboard === null,
    onSelect: () => actions.paste(folderId),
  };
}
