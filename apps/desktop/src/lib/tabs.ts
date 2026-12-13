// Editor tabs: which notes are open and which one is shown. Local UI state (saved in settings),
// never synced, so tab IDs are plain random UUIDs.
import type { Uuid } from "./ipc";

export interface Tab {
  id: string;
  /** `null` for an empty tab. */
  noteId: Uuid | null;
}

export interface TabsState {
  tabs: Tab[];
  activeId: string;
}

export function newTab(noteId: Uuid | null = null): Tab {
  return { id: crypto.randomUUID(), noteId };
}

export function initialTabs(): TabsState {
  const tab = newTab();
  return { tabs: [tab], activeId: tab.id };
}

export function activeTab(state: TabsState): Tab {
  return state.tabs.find((t) => t.id === state.activeId) ?? (state.tabs[0] as Tab);
}

/** Shows `noteId` in the active tab, or switches to a tab that already shows it. */
export function openInActive(state: TabsState, noteId: Uuid): TabsState {
  const current = activeTab(state);
  if (current.noteId === noteId) return state;
  const existing = state.tabs.find((t) => t.noteId === noteId);
  if (existing) return { ...state, activeId: existing.id };
  return {
    ...state,
    tabs: state.tabs.map((t) => (t.id === current.id ? { ...t, noteId } : t)),
  };
}

/** Opens a new tab right after the active one (showing `noteId`, or empty) and activates it. */
export function openInNew(state: TabsState, noteId: Uuid | null = null): TabsState {
  const tab = newTab(noteId);
  const i = state.tabs.findIndex((t) => t.id === state.activeId);
  const tabs = [...state.tabs];
  tabs.splice(i + 1, 0, tab);
  return { tabs, activeId: tab.id };
}

/** Closes a tab; the neighbour to its right (else left) becomes active. The last tab is never
 * removed, only emptied. */
export function closeTab(state: TabsState, id: string): TabsState {
  const i = state.tabs.findIndex((t) => t.id === id);
  if (i === -1) return state;
  if (state.tabs.length === 1) {
    return { ...state, tabs: [{ ...(state.tabs[0] as Tab), noteId: null }] };
  }
  const tabs = state.tabs.filter((t) => t.id !== id);
  const activeId =
    state.activeId === id ? (tabs[Math.min(i, tabs.length - 1)] as Tab).id : state.activeId;
  return { tabs, activeId };
}

/** Activates the tab `delta` steps away, wrapping around. */
export function cycleTab(state: TabsState, delta: number): TabsState {
  const n = state.tabs.length;
  const i = state.tabs.findIndex((t) => t.id === state.activeId);
  return { ...state, activeId: (state.tabs[(((i + delta) % n) + n) % n] as Tab).id };
}

/** Removes `noteId` from every tab (after it was trashed): extra tabs close, a lone tab empties. */
export function dropNote(state: TabsState, noteId: Uuid): TabsState {
  let next = state;
  for (const tab of state.tabs) {
    if (tab.noteId === noteId) next = closeTab(next, tab.id);
  }
  return next;
}

/** Tabs whose notes no longer exist become empty. */
export function pruneTabs(state: TabsState, exists: (noteId: Uuid) => boolean): TabsState {
  if (state.tabs.every((t) => t.noteId === null || exists(t.noteId))) return state;
  return {
    ...state,
    tabs: state.tabs.map((t) =>
      t.noteId !== null && !exists(t.noteId) ? { ...t, noteId: null } : t,
    ),
  };
}

export function serializeTabs(state: TabsState): string {
  return JSON.stringify(state);
}

/** Parses saved tabs; anything malformed yields a single empty tab. */
export function parseTabs(raw: string | undefined): TabsState {
  if (!raw) return initialTabs();
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return initialTabs();
    const { tabs, activeId } = value as { tabs?: unknown; activeId?: unknown };
    if (!Array.isArray(tabs)) return initialTabs();
    const clean: Tab[] = tabs.flatMap((t: unknown) => {
      if (!t || typeof t !== "object") return [];
      const { id, noteId } = t as { id?: unknown; noteId?: unknown };
      if (typeof id !== "string") return [];
      return [{ id, noteId: typeof noteId === "string" ? noteId : null }];
    });
    if (clean.length === 0) return initialTabs();
    const active =
      typeof activeId === "string" && clean.some((t) => t.id === activeId)
        ? activeId
        : (clean[0] as Tab).id;
    return { tabs: clean, activeId: active };
  } catch {
    return initialTabs();
  }
}

/** Setting that holds the open tabs of one workspace. */
export function tabsSettingKey(workspaceId: Uuid): string {
  return `ui.tabs.${workspaceId}`;
}

/**
 * The saved tabs of a workspace. Before workspaces could be switched there was one global list
 * (`ui.tabs`); the first workspace inherits it until it has tabs of its own.
 */
export function loadTabs(
  settings: Readonly<Record<string, string>>,
  workspaceId: Uuid,
  firstWorkspaceId: Uuid | undefined,
): TabsState {
  const legacy = firstWorkspaceId === workspaceId ? settings["ui.tabs"] : undefined;
  return parseTabs(settings[tabsSettingKey(workspaceId)] ?? legacy);
}
