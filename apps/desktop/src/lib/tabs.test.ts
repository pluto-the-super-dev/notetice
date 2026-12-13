import { describe, expect, it } from "vitest";
import {
  activeTab,
  closeTab,
  cycleTab,
  dropNote,
  loadTabs,
  openInActive,
  openInNew,
  parseTabs,
  pruneTabs,
  serializeTabs,
  type TabsState,
} from "./tabs";

const state = (notes: (string | null)[], active = 0): TabsState => {
  const tabs = notes.map((noteId, i) => ({ id: `t${i}`, noteId }));
  return { tabs, activeId: `t${active}` };
};
const notes = (s: TabsState) => s.tabs.map((t) => t.noteId);

describe("tabs", () => {
  it("opens a note in the active tab, or focuses the tab already showing it", () => {
    let s = openInActive(state([null]), "a");
    expect(notes(s)).toEqual(["a"]);
    s = openInActive(state(["a", "b"], 0), "b");
    expect(s.activeId).toBe("t1");
    expect(notes(s)).toEqual(["a", "b"]);
  });

  it("opens new tabs right after the active one", () => {
    const s = openInNew(state(["a", "b"], 0), "c");
    expect(notes(s)).toEqual(["a", "c", "b"]);
    expect(activeTab(s).noteId).toBe("c");
  });

  it("closes tabs and activates a neighbour, keeping one empty tab at the end", () => {
    let s = closeTab(state(["a", "b", "c"], 1), "t1");
    expect(notes(s)).toEqual(["a", "c"]);
    expect(s.activeId).toBe("t2");
    s = closeTab(state(["a", "b"], 1), "t1");
    expect(s.activeId).toBe("t0");
    s = closeTab(state(["a"]), "t0");
    expect(notes(s)).toEqual([null]);
    expect(closeTab(state(["a", "b"], 0), "t1").activeId).toBe("t0");
  });

  it("cycles with wrap-around", () => {
    expect(cycleTab(state(["a", "b", "c"], 2), 1).activeId).toBe("t0");
    expect(cycleTab(state(["a", "b", "c"], 0), -1).activeId).toBe("t2");
  });

  it("drops trashed notes and prunes missing ones", () => {
    expect(notes(dropNote(state(["a", "b", "a"]), "a"))).toEqual(["b"]);
    expect(notes(pruneTabs(state(["a", "x"]), (id) => id === "a"))).toEqual(["a", null]);
  });

  it("round-trips through settings and survives garbage", () => {
    const s = state(["a", null], 1);
    expect(parseTabs(serializeTabs(s))).toEqual(s);
    for (const raw of [undefined, "", "{", "[]", '{"tabs":[]}', '{"tabs":[1,{"id":2}]}']) {
      const parsed = parseTabs(raw);
      expect(parsed.tabs).toHaveLength(1);
      expect(parsed.activeId).toBe(parsed.tabs[0]?.id);
    }
    expect(parseTabs('{"tabs":[{"id":"x","noteId":"n"}],"activeId":"nope"}').activeId).toBe("x");
  });
});

describe("loadTabs", () => {
  const saved = serializeTabs({ tabs: [{ id: "t", noteId: "n" }], activeId: "t" });
  const other = serializeTabs({ tabs: [{ id: "u", noteId: null }], activeId: "u" });

  it("keeps tabs per workspace", () => {
    const settings = { "ui.tabs.a": saved, "ui.tabs.b": other };
    expect(loadTabs(settings, "a", "a").tabs[0]?.id).toBe("t");
    expect(loadTabs(settings, "b", "a").tabs[0]?.id).toBe("u");
  });

  it("gives the old global list to the first workspace only", () => {
    const settings = { "ui.tabs": saved };
    expect(loadTabs(settings, "a", "a").tabs[0]?.id).toBe("t");
    expect(loadTabs(settings, "b", "a").tabs[0]?.noteId).toBeNull();
  });
});
