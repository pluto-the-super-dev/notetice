// The sidebar tree: folders (nested) and notes, in the same order the core uses
// (crates/notetice-core/src/meta.rs: cmp_folders / cmp_notes), plus drag-and-drop targets.
import type { Folder, NoteMeta, Position, Uuid } from "./ipc";

export type TreeNode =
  | { kind: "folder"; folder: Folder; children: TreeNode[] }
  | { kind: "note"; note: NoteMeta };

export type ItemRef = { kind: "folder" | "note"; id: Uuid };

/** Keyed items first (by key), unkeyed after. */
function compareOrder(a: string | null, b: string | null): number {
  if (a !== null && b !== null) return a < b ? -1 : a > b ? 1 : 0;
  if (a !== null) return -1;
  if (b !== null) return 1;
  return 0;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareFolders(a: Folder, b: Folder): number {
  return (
    compareOrder(a.order, b.order) ||
    compareStrings(a.name.toLowerCase(), b.name.toLowerCase()) ||
    compareStrings(a.id, b.id)
  );
}

export function compareNotes(a: NoteMeta, b: NoteMeta): number {
  return compareOrder(a.order, b.order) || a.createdAt - b.createdAt || compareStrings(a.id, b.id);
}

/** A note whose folder is missing or deleted sits at the top level. */
export function effectiveFolder(note: NoteMeta, folderIds: ReadonlySet<Uuid>): Uuid | null {
  return note.folderId !== null && folderIds.has(note.folderId) ? note.folderId : null;
}

/** Builds the tree from live folders (effective parents, acyclic) and live notes. Within each
 * level, folders come first, then notes. */
export function buildTree(folders: Folder[], notes: NoteMeta[]): TreeNode[] {
  const folderIds = new Set(folders.map((f) => f.id));
  const folderKids = new Map<Uuid | null, Folder[]>();
  for (const f of folders) {
    const parent = f.parentId !== null && folderIds.has(f.parentId) ? f.parentId : null;
    const list = folderKids.get(parent) ?? [];
    list.push(f);
    folderKids.set(parent, list);
  }
  const noteKids = new Map<Uuid | null, NoteMeta[]>();
  for (const n of notes) {
    if (n.deletedAt !== null) continue;
    const parent = effectiveFolder(n, folderIds);
    const list = noteKids.get(parent) ?? [];
    list.push(n);
    noteKids.set(parent, list);
  }
  const seen = new Set<Uuid>();
  const level = (parent: Uuid | null): TreeNode[] => {
    const subfolders = [...(folderKids.get(parent) ?? [])].sort(compareFolders);
    const levelNotes = [...(noteKids.get(parent) ?? [])].sort(compareNotes);
    const nodes: TreeNode[] = [];
    for (const folder of subfolders) {
      // Defensive: the core already breaks cycles.
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      nodes.push({ kind: "folder", folder, children: level(folder.id) });
    }
    for (const note of levelNotes) nodes.push({ kind: "note", note });
    return nodes;
  };
  return level(null);
}

export interface Row {
  node: TreeNode;
  depth: number;
  parentId: Uuid | null;
}

export function nodeId(node: TreeNode): Uuid {
  return node.kind === "folder" ? node.folder.id : node.note.id;
}

/** Rows visible with the given folders expanded, in display order. */
export function visibleRows(tree: TreeNode[], expanded: ReadonlySet<Uuid>): Row[] {
  const rows: Row[] = [];
  const walk = (nodes: TreeNode[], depth: number, parentId: Uuid | null) => {
    for (const node of nodes) {
      rows.push({ node, depth, parentId });
      if (node.kind === "folder" && expanded.has(node.folder.id)) {
        walk(node.children, depth + 1, node.folder.id);
      }
    }
  };
  walk(tree, 0, null);
  return rows;
}

interface Placement {
  parentId: Uuid | null;
  /** Same-kind siblings in display order. */
  siblings: Uuid[];
}

/** Parent and same-kind siblings of every item. */
export function indexTree(tree: TreeNode[]): Map<Uuid, Placement> {
  const index = new Map<Uuid, Placement>();
  const walk = (nodes: TreeNode[], parentId: Uuid | null) => {
    const folders = nodes.filter((n) => n.kind === "folder").map(nodeId);
    const notes = nodes.filter((n) => n.kind === "note").map(nodeId);
    for (const node of nodes) {
      index.set(nodeId(node), {
        parentId,
        siblings: node.kind === "folder" ? folders : notes,
      });
      if (node.kind === "folder") walk(node.children, node.folder.id);
    }
  };
  walk(tree, null);
  return index;
}

/** Whether `id` is `ancestor` or lies inside it. */
export function isWithin(folders: Folder[], ancestor: Uuid, id: Uuid | null): boolean {
  const parents = new Map(folders.map((f) => [f.id, f.parentId]));
  let cur = id;
  for (let guard = 0; cur !== null && guard <= folders.length; guard++) {
    if (cur === ancestor) return true;
    cur = parents.get(cur) ?? null;
  }
  return false;
}

export type DropZone = "before" | "after" | "inside";

export type Move =
  | { kind: "folder"; id: Uuid; parentId: Uuid | null; position: Position }
  | { kind: "note"; id: Uuid; folderId: Uuid | null; position: Position };

/** Position right before `target` among `siblings`, ignoring the moved item itself. */
function before(siblings: Uuid[], target: Uuid, moving: Uuid): Position {
  const others = siblings.filter((s) => s !== moving);
  const i = others.indexOf(target);
  const prev = i > 0 ? others[i - 1] : undefined;
  return prev === undefined ? { kind: "first" } : { kind: "after", id: prev };
}

/**
 * Turns a drop of `dragged` onto `target` (`zone` = which part of the row) into a move, or
 * `null` when the drop is not allowed or changes nothing. Folders always sort before notes, so
 * a folder dropped next to a note lands last among that level's folders, and a note dropped
 * next to a folder lands first among that level's notes.
 */
export function dropMove(
  tree: TreeNode[],
  folders: Folder[],
  dragged: ItemRef,
  target: ItemRef,
  zone: DropZone,
): Move | null {
  if (dragged.id === target.id) return null;
  const index = indexTree(tree);
  const at = index.get(target.id);
  if (!at) return null;

  if (dragged.kind === "folder") {
    let parentId: Uuid | null;
    let position: Position;
    if (target.kind === "folder" && zone === "inside") {
      parentId = target.id;
      position = { kind: "last" };
    } else if (target.kind === "folder") {
      parentId = at.parentId;
      position =
        zone === "before"
          ? before(at.siblings, target.id, dragged.id)
          : { kind: "after", id: target.id };
    } else {
      parentId = at.parentId;
      position = { kind: "last" };
    }
    if (parentId !== null && isWithin(folders, dragged.id, parentId)) return null;
    return { kind: "folder", id: dragged.id, parentId, position };
  }

  if (target.kind === "folder") {
    if (zone === "inside") {
      return { kind: "note", id: dragged.id, folderId: target.id, position: { kind: "last" } };
    }
    return { kind: "note", id: dragged.id, folderId: at.parentId, position: { kind: "first" } };
  }
  const position =
    zone === "before"
      ? before(at.siblings, target.id, dragged.id)
      : { kind: "after" as const, id: target.id };
  return { kind: "note", id: dragged.id, folderId: at.parentId, position };
}

/** Folder that a paste lands in when `focused` has focus: the folder itself, or a note's
 * folder. */
export function pasteFolder(tree: TreeNode[], focused: ItemRef | null): Uuid | null {
  if (!focused) return null;
  if (focused.kind === "folder") return focused.id;
  return indexTree(tree).get(focused.id)?.parentId ?? null;
}

/** IDs of `folderId` and its ancestors, outermost first (for breadcrumbs and auto-expand). */
export function folderPath(folders: Folder[], folderId: Uuid | null): Folder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path: Folder[] = [];
  let cur = folderId !== null ? byId.get(folderId) : undefined;
  while (cur && path.length <= folders.length) {
    path.unshift(cur);
    cur = cur.parentId !== null ? byId.get(cur.parentId) : undefined;
  }
  return path;
}
