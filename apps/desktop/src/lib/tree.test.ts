import { describe, expect, it } from "vitest";
import type { Folder, NoteMeta } from "./ipc";
import {
  buildTree,
  dropMove,
  folderPath,
  isWithin,
  nodeId,
  pasteFolder,
  type TreeNode,
  visibleRows,
} from "./tree";

function folder(id: string, parentId: string | null, order: string | null, name = id): Folder {
  return { id, name, parentId, order, createdAt: 0, deletedAt: null };
}

function note(id: string, folderId: string | null, order: string | null, createdAt = 0): NoteMeta {
  return {
    id,
    workspaceId: "ws",
    title: id,
    folderId,
    pinned: false,
    inInbox: false,
    order,
    createdBy: null,
    createdAt,
    updatedAt: 0,
    deletedAt: null,
  };
}

function shape(nodes: TreeNode[]): unknown[] {
  return nodes.map((n) => (n.kind === "folder" ? { [n.folder.id]: shape(n.children) } : n.note.id));
}

// Tree used by most tests:
//   A/            (order V)
//     A1/
//     n3
//   B/            (order W)
//   n1, n2        (top level)
const folders = [folder("B", null, "W"), folder("A", null, "V"), folder("A1", "A", null)];
const notes = [note("n2", null, "W"), note("n1", null, "V"), note("n3", "A", null)];
const tree = buildTree(folders, notes);

describe("buildTree", () => {
  it("nests folders and notes, folders first, by order key", () => {
    expect(shape(tree)).toEqual([{ A: [{ A1: [] }, "n3"] }, { B: [] }, "n1", "n2"]);
  });

  it("puts unkeyed items last: folders by name, notes oldest first", () => {
    const t = buildTree(
      [folder("x", null, null, "zeta"), folder("y", null, null, "Alpha"), folder("z", null, "V")],
      [note("late", null, null, 2), note("early", null, null, 1), note("keyed", null, "V", 3)],
    );
    expect(t.map(nodeId)).toEqual(["z", "y", "x", "keyed", "early", "late"]);
  });

  it("treats notes in unknown folders and trashed notes correctly", () => {
    const trashed = { ...note("gone", null, null), deletedAt: 5 };
    const t = buildTree([], [note("orphan", "missing", null), trashed]);
    expect(t.map(nodeId)).toEqual(["orphan"]);
  });
});

describe("visibleRows", () => {
  it("only descends into expanded folders", () => {
    expect(visibleRows(tree, new Set()).map((r) => nodeId(r.node))).toEqual(["A", "B", "n1", "n2"]);
    const rows = visibleRows(tree, new Set(["A"]));
    expect(rows.map((r) => [nodeId(r.node), r.depth])).toEqual([
      ["A", 0],
      ["A1", 1],
      ["n3", 1],
      ["B", 0],
      ["n1", 0],
      ["n2", 0],
    ]);
  });
});

describe("dropMove", () => {
  it("reorders folders before and after a sibling", () => {
    expect(
      dropMove(tree, folders, { kind: "folder", id: "B" }, { kind: "folder", id: "A" }, "before"),
    ).toEqual({
      kind: "folder",
      id: "B",
      parentId: null,
      position: { kind: "first" },
    });
    expect(
      dropMove(tree, folders, { kind: "folder", id: "A" }, { kind: "folder", id: "B" }, "after"),
    ).toEqual({
      kind: "folder",
      id: "A",
      parentId: null,
      position: { kind: "after", id: "B" },
    });
  });

  it("nests a folder inside another, but never inside itself", () => {
    expect(
      dropMove(tree, folders, { kind: "folder", id: "B" }, { kind: "folder", id: "A1" }, "inside"),
    ).toEqual({
      kind: "folder",
      id: "B",
      parentId: "A1",
      position: { kind: "last" },
    });
    expect(
      dropMove(tree, folders, { kind: "folder", id: "A" }, { kind: "folder", id: "A1" }, "inside"),
    ).toBeNull();
    expect(
      dropMove(tree, folders, { kind: "folder", id: "A" }, { kind: "folder", id: "A1" }, "after"),
    ).toBeNull();
    expect(
      dropMove(tree, folders, { kind: "folder", id: "A" }, { kind: "folder", id: "A" }, "inside"),
    ).toBeNull();
  });

  it("moves notes into folders and between notes", () => {
    expect(
      dropMove(tree, folders, { kind: "note", id: "n1" }, { kind: "folder", id: "B" }, "inside"),
    ).toEqual({
      kind: "note",
      id: "n1",
      folderId: "B",
      position: { kind: "last" },
    });
    expect(
      dropMove(tree, folders, { kind: "note", id: "n2" }, { kind: "note", id: "n1" }, "before"),
    ).toEqual({
      kind: "note",
      id: "n2",
      folderId: null,
      position: { kind: "first" },
    });
    expect(
      dropMove(tree, folders, { kind: "note", id: "n1" }, { kind: "note", id: "n3" }, "after"),
    ).toEqual({
      kind: "note",
      id: "n1",
      folderId: "A",
      position: { kind: "after", id: "n3" },
    });
  });

  it("keeps folders above notes", () => {
    expect(
      dropMove(tree, folders, { kind: "note", id: "n3" }, { kind: "folder", id: "B" }, "after"),
    ).toEqual({
      kind: "note",
      id: "n3",
      folderId: null,
      position: { kind: "first" },
    });
    expect(
      dropMove(tree, folders, { kind: "folder", id: "B" }, { kind: "note", id: "n3" }, "before"),
    ).toEqual({
      kind: "folder",
      id: "B",
      parentId: "A",
      position: { kind: "last" },
    });
  });
});

describe("helpers", () => {
  it("pastes into the focused folder or the focused note's folder", () => {
    expect(pasteFolder(tree, { kind: "folder", id: "A1" })).toBe("A1");
    expect(pasteFolder(tree, { kind: "note", id: "n3" })).toBe("A");
    expect(pasteFolder(tree, { kind: "note", id: "n1" })).toBeNull();
    expect(pasteFolder(tree, null)).toBeNull();
  });

  it("finds ancestors", () => {
    expect(isWithin(folders, "A", "A1")).toBe(true);
    expect(isWithin(folders, "A1", "A")).toBe(false);
    expect(folderPath(folders, "A1").map((f) => f.id)).toEqual(["A", "A1"]);
    expect(folderPath(folders, null)).toEqual([]);
  });
});
