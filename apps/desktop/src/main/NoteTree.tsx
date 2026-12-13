import { ChevronRight, Ellipsis, FileText, FolderClosed, FolderOpen, Plus } from "lucide-react";
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useRef,
  useState,
} from "react";
import { displayTitle } from "../lib/format";
import type { Folder, Uuid } from "../lib/ipc";
import {
  type DropZone,
  dropMove,
  type ItemRef,
  indexTree,
  nodeId,
  pasteFolder,
  type Row,
  type TreeNode,
  visibleRows,
} from "../lib/tree";
import { ContextMenu, type MenuEntry } from "./ContextMenu";
import { FolderNameForm } from "./FolderNameForm";
import { folderMenu, type NoteActions, noteMenu, pasteItem } from "./noteActions";

/** Inline "new folder" field: where it appears. */
export interface AddingFolder {
  parentId: Uuid | null;
}

interface NoteTreeProps {
  tree: TreeNode[];
  folders: Folder[];
  expanded: ReadonlySet<Uuid>;
  onExpanded: (id: Uuid, open: boolean) => void;
  activeNoteId: Uuid | null;
  actions: NoteActions;
  adding: AddingFolder | null;
  onAdding: (adding: AddingFolder | null) => void;
  labelledBy: string;
}

const DRAG_TYPE = "application/x-notetice-item";
const AUTO_EXPAND_MS = 600;

type MenuState = { x: number; y: number; label: string; items: MenuEntry[] };
type DropState = { id: Uuid | "end"; zone: DropZone };

function refOf(node: TreeNode): ItemRef {
  return { kind: node.kind, id: nodeId(node) };
}

/** Which part of a row the pointer is over: folders accept drops "inside" on their middle half. */
function zoneAt(e: DragEvent<HTMLElement>, kind: ItemRef["kind"]): DropZone {
  const rect = e.currentTarget.getBoundingClientRect();
  const y = (e.clientY - rect.top) / rect.height;
  if (kind === "folder") return y < 0.25 ? "before" : y > 0.75 ? "after" : "inside";
  return y < 0.5 ? "before" : "after";
}

export function NoteTree(props: NoteTreeProps) {
  const { tree, folders, expanded, onExpanded, actions, adding, onAdding } = props;
  const [focusedId, setFocusedId] = useState<Uuid | null>(null);
  const [renaming, setRenaming] = useState<Uuid | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [drop, setDrop] = useState<DropState | null>(null);
  const dragged = useRef<ItemRef | null>(null);
  const expandTimer = useRef<{ id: Uuid; timer: ReturnType<typeof setTimeout> } | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  const rows = visibleRows(tree, expanded);
  // The row that takes Tab focus: the focused one if still visible, else the open note, else
  // the first row.
  const tabStop =
    rows.find((r) => nodeId(r.node) === focusedId) ??
    rows.find((r) => nodeId(r.node) === props.activeNoteId) ??
    rows[0];

  const focusRow = (id: Uuid) => {
    setFocusedId(id);
    requestAnimationFrame(() =>
      treeRef.current?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus(),
    );
  };

  const openMenu = (x: number, y: number, row: Row) => {
    const { node } = row;
    if (node.kind === "note") {
      setMenu({ x, y, label: displayTitle(node.note.title), items: noteMenu(node.note, actions) });
    } else {
      const folder = node.folder;
      setMenu({
        x,
        y,
        label: folder.name,
        items: folderMenu(folder, actions, {
          rename: () => setRenaming(folder.id),
          addSubfolder: () => {
            onExpanded(folder.id, true);
            onAdding({ parentId: folder.id });
          },
        }),
      });
    }
  };

  const reorder = (row: Row, step: -1 | 1) => {
    const ref = refOf(row.node);
    const siblings = indexTree(tree).get(ref.id)?.siblings ?? [];
    const i = siblings.indexOf(ref.id);
    const j = i + step;
    if (i === -1 || j < 0 || j >= siblings.length) return;
    const target = siblings[j] as Uuid;
    const move = dropMove(
      tree,
      folders,
      ref,
      { kind: ref.kind, id: target },
      step < 0 ? "before" : "after",
    );
    if (move) actions.move(move);
    focusRow(ref.id);
  };

  const onRowKeyDown = (e: KeyboardEvent<HTMLElement>, row: Row, index: number) => {
    if (e.target !== e.currentTarget) return;
    const { node } = row;
    const id = nodeId(node);
    const mod = e.metaKey || e.ctrlKey;
    const isOpenFolder = node.kind === "folder" && expanded.has(id);
    let handled = true;
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      reorder(row, e.key === "ArrowUp" ? -1 : 1);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const next = rows[index + (e.key === "ArrowDown" ? 1 : -1)];
      if (next) focusRow(nodeId(next.node));
    } else if (e.key === "Home" || e.key === "End") {
      const next = e.key === "Home" ? rows[0] : rows[rows.length - 1];
      if (next) focusRow(nodeId(next.node));
    } else if (e.key === "ArrowRight") {
      if (node.kind !== "folder") handled = false;
      else if (!isOpenFolder) onExpanded(id, true);
      else if (rows[index + 1]?.parentId === id) focusRow(nodeId((rows[index + 1] as Row).node));
    } else if (e.key === "ArrowLeft") {
      if (isOpenFolder) onExpanded(id, false);
      else if (row.parentId) focusRow(row.parentId);
    } else if (e.key === "Enter" || (e.key === " " && !mod)) {
      if (node.kind === "note") actions.open(id, mod);
      else onExpanded(id, !isOpenFolder);
    } else if (e.key === "F2" && node.kind === "folder") {
      setRenaming(id);
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "x") {
      actions.cut(refOf(node));
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "c" && node.kind === "note") {
      actions.copy(refOf(node));
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "v") {
      actions.paste(pasteFolder(tree, refOf(node)));
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      const rect = e.currentTarget.getBoundingClientRect();
      openMenu(rect.left + 24, rect.bottom, row);
    } else {
      handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // Drag and drop

  const clearExpandTimer = () => {
    if (expandTimer.current) clearTimeout(expandTimer.current.timer);
    expandTimer.current = null;
  };

  const endDrag = () => {
    dragged.current = null;
    setDrop(null);
    clearExpandTimer();
  };

  const onDragStart = (e: DragEvent<HTMLElement>, node: TreeNode) => {
    const ref = refOf(node);
    dragged.current = ref;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ref));
    e.dataTransfer.setData(
      "text/plain",
      node.kind === "note" ? displayTitle(node.note.title) : node.folder.name,
    );
  };

  const onDragOver = (e: DragEvent<HTMLElement>, node: TreeNode) => {
    const from = dragged.current;
    if (!from) return;
    const target = refOf(node);
    const zone = zoneAt(e, target.kind);
    if (!dropMove(tree, folders, from, target, zone)) {
      setDrop(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (drop?.id !== target.id || drop.zone !== zone) setDrop({ id: target.id, zone });
    // Hovering over a closed folder opens it after a moment.
    if (target.kind === "folder" && zone === "inside" && !expanded.has(target.id)) {
      if (expandTimer.current?.id !== target.id) {
        clearExpandTimer();
        expandTimer.current = {
          id: target.id,
          timer: setTimeout(() => onExpanded(target.id, true), AUTO_EXPAND_MS),
        };
      }
    } else {
      clearExpandTimer();
    }
  };

  const onDrop = (e: DragEvent<HTMLElement>, node: TreeNode) => {
    e.preventDefault();
    const from = dragged.current;
    const target = refOf(node);
    const move = from && dropMove(tree, folders, from, target, zoneAt(e, target.kind));
    endDrag();
    if (move) actions.move(move);
  };

  // Dropping on the empty space below the tree moves the item to the top level, last.
  const onEndDragOver = (e: DragEvent<HTMLElement>) => {
    if (!dragged.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (drop?.id !== "end") setDrop({ id: "end", zone: "after" });
  };

  const onEndDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    const from = dragged.current;
    endDrag();
    if (!from) return;
    if (from.kind === "folder") {
      actions.move({ kind: "folder", id: from.id, parentId: null, position: { kind: "last" } });
    } else {
      actions.move({ kind: "note", id: from.id, folderId: null, position: { kind: "last" } });
    }
  };

  const onRowClick = (e: MouseEvent<HTMLElement>, node: TreeNode) => {
    const id = nodeId(node);
    setFocusedId(id);
    if (node.kind === "note") actions.open(id, e.metaKey || e.ctrlKey);
    else onExpanded(id, !expanded.has(id));
  };

  const cutId = actions.clipboard?.mode === "cut" ? actions.clipboard.item.id : null;

  const addRow = (parentId: Uuid | null, depth: number) => (
    <div className="tree-row tree-adding" style={{ "--depth": depth } as React.CSSProperties}>
      <FolderNameForm
        initial=""
        label="New folder name"
        onDone={(name) => {
          onAdding(null);
          if (name) props.actions.createFolder(parentId, name);
        }}
      />
    </div>
  );

  return (
    <>
      <div
        ref={treeRef}
        role="tree"
        className="tree"
        aria-labelledby={props.labelledBy}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          setMenu({
            x: e.clientX,
            y: e.clientY,
            label: "Notes",
            items: [
              { label: "New note", onSelect: () => actions.createNote(null) },
              { label: "New folder", onSelect: () => onAdding({ parentId: null }) },
              pasteItem(actions, null),
            ],
          });
        }}
      >
        {adding?.parentId === null && addRow(null, 0)}
        {rows.map((row, index) => {
          const { node, depth } = row;
          const id = nodeId(node);
          const isFolder = node.kind === "folder";
          const open = isFolder && expanded.has(id);
          const dropHere = drop?.id === id ? drop.zone : undefined;
          const label = isFolder ? node.folder.name : displayTitle(node.note.title);
          const untitled = !isFolder && node.note.title.trim() === "";
          return (
            <div key={id} role="none" className="tree-item">
              <div
                role="treeitem"
                className="tree-row"
                data-id={id}
                data-kind={node.kind}
                data-drop={dropHere}
                data-cut={cutId === id ? "" : undefined}
                aria-level={depth + 1}
                aria-expanded={isFolder ? open : undefined}
                aria-current={!isFolder && id === props.activeNoteId ? "page" : undefined}
                aria-selected={id === focusedId}
                tabIndex={tabStop && nodeId(tabStop.node) === id ? 0 : -1}
                style={{ "--depth": depth } as React.CSSProperties}
                draggable={renaming !== id}
                onClick={(e) => onRowClick(e, node)}
                onAuxClick={(e) => {
                  if (e.button === 1 && node.kind === "note") actions.open(id, true);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setFocusedId(id);
                  openMenu(e.clientX, e.clientY, row);
                }}
                onFocus={(e) => {
                  if (e.target === e.currentTarget) setFocusedId(id);
                }}
                onKeyDown={(e) => onRowKeyDown(e, row, index)}
                onDragStart={(e) => onDragStart(e, node)}
                onDragOver={(e) => onDragOver(e, node)}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null);
                }}
                onDrop={(e) => onDrop(e, node)}
                onDragEnd={endDrag}
              >
                {isFolder ? (
                  <span className="tree-twisty" aria-hidden="true">
                    <ChevronRight size={14} />
                  </span>
                ) : (
                  <span className="tree-twisty" aria-hidden="true" />
                )}
                <span className="tree-icon" aria-hidden="true">
                  {isFolder ? (
                    open ? (
                      <FolderOpen size={16} />
                    ) : (
                      <FolderClosed size={16} />
                    )
                  ) : (
                    <FileText size={16} />
                  )}
                </span>
                {renaming === id && isFolder ? (
                  <FolderNameForm
                    initial={node.folder.name}
                    label={`Rename folder ${node.folder.name}`}
                    onDone={(name) => {
                      setRenaming(null);
                      if (name && name !== node.folder.name) actions.renameFolder(id, name);
                      focusRow(id);
                    }}
                  />
                ) : (
                  <span className={untitled ? "tree-label untitled" : "tree-label"}>{label}</span>
                )}
                {renaming !== id && (
                  <span className="tree-actions">
                    {isFolder && (
                      <button
                        type="button"
                        className="icon-button on-ink tree-action"
                        tabIndex={-1}
                        aria-label={`New note in ${label}`}
                        title="New note in this folder"
                        onClick={(e) => {
                          e.stopPropagation();
                          actions.createNote(id);
                        }}
                      >
                        <Plus size={14} aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-button on-ink tree-action"
                      tabIndex={-1}
                      aria-label={`More actions for ${label}`}
                      title="More actions"
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        setFocusedId(id);
                        openMenu(rect.left, rect.bottom + 4, row);
                      }}
                    >
                      <Ellipsis size={14} aria-hidden="true" />
                    </button>
                  </span>
                )}
              </div>
              {isFolder && open && adding?.parentId === id && addRow(id, depth + 1)}
              {isFolder && open && node.children.length === 0 && adding?.parentId !== id && (
                <p className="tree-empty" style={{ "--depth": depth + 1 } as React.CSSProperties}>
                  Empty
                </p>
              )}
            </div>
          );
        })}
        {rows.length === 0 && adding === null && (
          <p className="tree-empty" style={{ "--depth": 0 } as React.CSSProperties}>
            No notes yet
          </p>
        )}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target only; moves are also reachable with Cut and Paste */}
        <div
          className="tree-end"
          data-drop={drop?.id === "end" ? "after" : undefined}
          onDragOver={onEndDragOver}
          onDragLeave={() => setDrop((d) => (d?.id === "end" ? null : d))}
          onDrop={onEndDrop}
        />
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={menu.label}
          items={menu.items}
          onClose={closeMenu}
        />
      )}
    </>
  );
}
