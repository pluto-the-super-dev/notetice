import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import {
  applyLocalUpdate,
  createFolder,
  createNote,
  DOC_ID_HEADER,
  getAppInfo,
  loadDoc,
  moveFolder,
  moveNote,
  ORIGIN_HEADER,
  splitSnippet,
  updateNoteMeta,
} from "./ipc";

describe("ipc", () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it("getAppInfo calls app_info", async () => {
    invoke.mockResolvedValue({ version: "0.1.0", dataDir: "/d", deviceId: "x" });
    await expect(getAppInfo()).resolves.toMatchObject({ version: "0.1.0" });
    expect(invoke).toHaveBeenCalledWith("app_info");
  });

  it("createNote sends explicit nulls and defaults", async () => {
    invoke.mockResolvedValue({});
    await createNote("ws");
    expect(invoke).toHaveBeenCalledWith("create_note", {
      workspaceId: "ws",
      folderId: null,
      inInbox: false,
    });
  });

  it("folder and note moves send the position as a tagged object", async () => {
    invoke.mockResolvedValue({});
    await createFolder("ws", "Ideas");
    expect(invoke).toHaveBeenCalledWith("create_folder", {
      workspaceId: "ws",
      name: "Ideas",
      parentId: null,
    });
    await moveFolder("ws", "f", "p", { kind: "after", id: "s" });
    expect(invoke).toHaveBeenCalledWith("move_folder", {
      workspaceId: "ws",
      folderId: "f",
      parentId: "p",
      position: { kind: "after", id: "s" },
    });
    await moveNote("n", null, { kind: "first" });
    expect(invoke).toHaveBeenCalledWith("move_note", {
      noteId: "n",
      folderId: null,
      position: { kind: "first" },
    });
  });

  it("loadDoc returns bytes from an ArrayBuffer or a number array", async () => {
    invoke.mockResolvedValueOnce(new Uint8Array([1, 2]).buffer);
    expect(Array.from(await loadDoc("d"))).toEqual([1, 2]);
    invoke.mockResolvedValueOnce([3]);
    expect(Array.from(await loadDoc("d"))).toEqual([3]);
    expect(invoke).toHaveBeenCalledWith("load_doc", { docId: "d" });
  });

  it("applyLocalUpdate sends a raw body with the doc id and origin headers", async () => {
    invoke.mockResolvedValue({});
    const update = new Uint8Array([9, 9]);
    await applyLocalUpdate("doc", update, "editor-1");
    expect(invoke).toHaveBeenCalledWith("apply_local_update", update, {
      headers: { [DOC_ID_HEADER]: "doc", [ORIGIN_HEADER]: "editor-1" },
    });
  });

  it("updateNoteMeta keeps null folderId (move out of folder)", async () => {
    invoke.mockResolvedValue({});
    await updateNoteMeta("n", { folderId: null });
    expect(invoke).toHaveBeenCalledWith("update_note_meta", {
      noteId: "n",
      patch: { folderId: null },
    });
  });

  it("splitSnippet separates highlighted terms", () => {
    expect(splitSnippet("Buy \u0002café\u0003 beans")).toEqual([
      { text: "Buy ", match: false },
      { text: "café", match: true },
      { text: " beans", match: false },
    ]);
    expect(splitSnippet("plain")).toEqual([{ text: "plain", match: false }]);
    expect(splitSnippet("\u0002open")).toEqual([{ text: "open", match: true }]);
  });
});
