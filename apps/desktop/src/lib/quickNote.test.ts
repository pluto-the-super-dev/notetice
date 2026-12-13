import { readFileSync } from "node:fs";
import { BlockNoteEditor } from "@blocknote/core";
import { blocksToYDoc, yXmlFragmentToBlocks } from "@blocknote/core/yjs";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

import { NOTE_FRAGMENT } from "./noteSync";
import { appendParagraphs, quickNoteLines } from "./quickNote";

const editor = BlockNoteEditor.create();
const FIXTURE = new URL(
  "../../../../crates/notetice-core/tests/fixtures/blocknote-note.bin",
  import.meta.url,
);

function summary(doc: Y.Doc): string[] {
  return yXmlFragmentToBlocks(editor, doc.getXmlFragment(NOTE_FRAGMENT)).map((b) => {
    const text = (b.content as { text: string }[]).map((c) => c.text).join("");
    return `${b.type}:${text}`;
  });
}

describe("appendParagraphs", () => {
  it("adds one paragraph per line after the existing blocks", () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(readFileSync(FIXTURE)));
    const before = summary(doc);
    appendParagraphs(doc.getXmlFragment(NOTE_FRAGMENT), "buy tea\n\nand milk");
    expect(summary(doc)).toEqual([
      ...before,
      "paragraph:buy tea",
      "paragraph:",
      "paragraph:and milk",
    ]);
  });

  it("creates the block group in a note that was never opened", () => {
    const doc = new Y.Doc();
    appendParagraphs(doc.getXmlFragment(NOTE_FRAGMENT), "first");
    expect(summary(doc)).toEqual(["paragraph:first"]);
  });

  it("fills the empty paragraph a fresh note ends with", () => {
    const doc = blocksToYDoc(editor, [{ type: "paragraph" }], NOTE_FRAGMENT);
    appendParagraphs(doc.getXmlFragment(NOTE_FRAGMENT), "a\nb");
    expect(summary(doc)).toEqual(["paragraph:a", "paragraph:b"]);
  });

  it("ignores blank input", () => {
    const doc = new Y.Doc();
    appendParagraphs(doc.getXmlFragment(NOTE_FRAGMENT), " \n ");
    expect(doc.getXmlFragment(NOTE_FRAGMENT).length).toBe(0);
  });

  it("trims blank lines at both ends only", () => {
    expect(quickNoteLines("\n\n a\n\nb \n")).toEqual([" a", "", "b"]);
  });
});
