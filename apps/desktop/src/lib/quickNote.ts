// Appends plain text to a note's Yjs document in BlockNote's block layout:
// blockGroup > blockContainer{id} > paragraph > text. A schema change in BlockNote shows up
// as a failure in quickNote.test.ts, which reads the result back with BlockNote itself.
import * as Y from "yjs";
import type { NoteSync } from "./noteSync";

const PARAGRAPH_ATTRS = { backgroundColor: "default", textColor: "default", textAlignment: "left" };

function paragraph(text: string): Y.XmlElement {
  const p = new Y.XmlElement("paragraph");
  for (const [k, v] of Object.entries(PARAGRAPH_ATTRS)) p.setAttribute(k, v);
  if (text) p.insert(0, [new Y.XmlText(text)]);
  return p;
}

function container(text: string): Y.XmlElement {
  const c = new Y.XmlElement("blockContainer");
  c.setAttribute("id", crypto.randomUUID());
  c.insert(0, [paragraph(text)]);
  return c;
}

/** The trailing empty paragraph BlockNote keeps in a fresh note, if that is what the note ends with. */
function trailingEmptyParagraph(group: Y.XmlElement): Y.XmlElement | null {
  const last = group.get(group.length - 1);
  if (!(last instanceof Y.XmlElement) || last.length !== 1) return null;
  const p = last.get(0);
  return p instanceof Y.XmlElement && p.nodeName === "paragraph" && p.length === 0 ? p : null;
}

/** Splits input into lines, dropping blank lines at both ends. */
export function quickNoteLines(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/^\n+|\s+$/g, "")
    .split("\n");
}

/** Appends one paragraph block per line of `text` (shortcut: plain text only, no Markdown). */
export function appendParagraphs(fragment: Y.XmlFragment, text: string): void {
  const lines = quickNoteLines(text);
  if (lines.length === 1 && lines[0] === "") return;
  const insert = () => {
    let group = fragment.get(0);
    if (!(group instanceof Y.XmlElement)) {
      group = new Y.XmlElement("blockGroup");
      fragment.insert(0, [group]);
    }
    let rest = lines;
    const empty = trailingEmptyParagraph(group);
    if (empty && lines[0]) {
      empty.insert(0, [new Y.XmlText(lines[0])]);
      rest = lines.slice(1);
    }
    group.insert(
      group.length,
      rest.map((line) => container(line)),
    );
  };
  if (fragment.doc) fragment.doc.transact(insert);
  else insert();
}

/** Appends `text` to the note opened by `open` and waits until it is on disk. */
export async function appendToNote(open: () => Promise<NoteSync>, text: string): Promise<void> {
  const sync = await open();
  try {
    appendParagraphs(sync.fragment, text);
  } finally {
    await sync.close();
  }
}
