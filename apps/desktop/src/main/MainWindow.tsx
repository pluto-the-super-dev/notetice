import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { Download, Inbox, PanelLeft, SquarePen } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { referencedAttachments } from "../lib/attachments";
import { displayTitle } from "../lib/format";
import {
  createFolder,
  createNote,
  createWorkspace,
  deleteFolder,
  deleteNote,
  duplicateNote,
  type Folder,
  getAttachments,
  getProfile,
  getSettings,
  type InboxItem,
  listFolders,
  listInbox,
  listMembers,
  listNotes,
  listWorkspaces,
  loadDoc,
  type Member,
  type MenuCommand,
  markInboxRead,
  moveFolder,
  moveNote,
  type NoteMeta,
  type NotePatch,
  onMenu,
  onNotesChanged,
  type Profile,
  purgeNotes,
  renameFolder,
  restoreNote,
  type SearchHit,
  search,
  setProfile,
  setSetting,
  type Uuid,
  updateNoteMeta,
  type Workspace,
  writeExportFiles,
} from "../lib/ipc";
import {
  linkAttachments,
  markdownFileName,
  noteToMarkdown,
  splitPath,
  workspaceExportFiles,
} from "../lib/markdown";
import type { SaveState } from "../lib/noteSync";
import { flushAll } from "../lib/pendingWrites";
import {
  activeTab,
  closeTab,
  cycleTab,
  dropNote,
  initialTabs,
  openInActive,
  openInNew,
  parseTabs,
  pruneTabs,
  serializeTabs,
  type TabsState,
} from "../lib/tabs";
import { buildTree, effectiveFolder, folderPath, isWithin, type Move } from "../lib/tree";
import { membersResolver } from "../lib/users";
import { NameSheet } from "./NameSheet";
import { NoteEditor } from "./NoteEditor";
import { type Clipboard, IS_MAC, MOD, type NoteActions } from "./noteActions";
import { type SectionId, Sidebar } from "./Sidebar";
import { TabBar } from "./TabBar";

const SEARCH_DELAY_MS = 120;
const SAVE_UI_DELAY_MS = 300;
const TOAST_MS = 5000;
const WORKSPACE_SETTING = "ui.workspace";
const SIDEBAR_SETTING = "ui.sidebar_collapsed";
const TABS_SETTING = "ui.tabs";
const EXPANDED_SETTING = "ui.expanded_folders";
const SECTIONS_SETTING = "ui.collapsed_sections";

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String(err.message);
  return String(err);
}

function parseIdList(raw: string | undefined): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** Saves a UI setting a moment after it last changed. */
function useSavedSetting(key: string, value: string, ready: boolean, fail: (e: unknown) => void) {
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => setSetting(key, value).catch(fail), SAVE_UI_DELAY_MS);
    return () => clearTimeout(t);
  }, [key, value, ready, fail]);
}

export function MainWindow() {
  const [profile, setProfileState] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  useEffect(() => {
    getProfile()
      .then(setProfileState)
      .catch((err: unknown) => setProfileError(errorMessage(err)));
  }, []);

  if (profileError) {
    return (
      <div className="name-sheet">
        <p className="name-error" role="alert">
          note-tice! could not start: {profileError}
        </p>
      </div>
    );
  }
  if (!profile) return <div className="name-sheet" data-tauri-drag-region />;
  if (!profile.name) {
    return (
      <NameSheet initial="" onSave={async (name) => setProfileState(await setProfile(name))} />
    );
  }
  return (
    <WorkspaceHost
      profile={{ userId: profile.userId, name: profile.name }}
      onProfile={setProfileState}
    />
  );
}

/** Knows every workspace and which one is open; the window below is rebuilt when it changes. */
function WorkspaceHost(props: {
  profile: { userId: Uuid; name: string };
  onProfile: (profile: Profile) => void;
}) {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [currentId, setCurrentId] = useState<Uuid | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([listWorkspaces(), getSettings()])
      .then(([list, settings]) => {
        setWorkspaces(list);
        const last = settings[WORKSPACE_SETTING];
        setCurrentId((list.find((w) => w.id === last) ?? list[0])?.id ?? null);
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }, []);

  const open = useCallback(async (id: Uuid) => {
    await flushAll(); // Edits still in flight belong to the workspace being left.
    setCurrentId(id);
    await setSetting(WORKSPACE_SETTING, id);
  }, []);

  const create = useCallback(
    async (name: string) => {
      const ws = await createWorkspace(name);
      setWorkspaces((list) => [...(list ?? []), ws]);
      await open(ws.id);
    },
    [open],
  );

  const workspace = workspaces?.find((w) => w.id === currentId);
  if (error) {
    return (
      <div className="name-sheet">
        <p className="name-error" role="alert">
          note-tice! could not start: {error}
        </p>
      </div>
    );
  }
  if (!workspaces || !workspace) return <div className="name-sheet" data-tauri-drag-region />;
  return (
    <WorkspaceWindow
      key={workspace.id}
      profile={props.profile}
      onProfile={props.onProfile}
      workspace={workspace}
      workspaces={workspaces}
      onSwitchWorkspace={(id) => void open(id)}
      onCreateWorkspace={create}
    />
  );
}

function WorkspaceWindow(props: {
  profile: { userId: Uuid; name: string };
  onProfile: (profile: Profile) => void;
  workspace: Workspace;
  workspaces: Workspace[];
  onSwitchWorkspace: (id: Uuid) => void;
  onCreateWorkspace: (name: string) => Promise<void>;
}) {
  const me = props.profile.userId;
  const workspace = props.workspace;
  const tabsSetting = `${TABS_SETTING}.${workspace.id}`;
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [trash, setTrash] = useState<NoteMeta[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [tabs, setTabs] = useState<TabsState>(initialTabs);
  const [freshNoteId, setFreshNoteId] = useState<Uuid | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<Uuid>>(new Set());
  const [collapsedSections, setCollapsedSections] = useState<ReadonlySet<SectionId>>(new Set());
  const [clipboard, setClipboard] = useState<Clipboard | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [inboxSignal, setInboxSignal] = useState(0);
  const [members, setMembers] = useState<Member[]>([]);
  const [inboxItems, setInboxItems] = useState<InboxItem[]>([]);
  const [focusThread, setFocusThread] = useState<{
    noteId: Uuid;
    threadId: string;
    nonce: number;
  } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [namingWorkspace, setNamingWorkspace] = useState(false);
  // Bumped to reopen the active note's editor from storage (see openInboxItem).
  const [editorReload, setEditorReload] = useState(0);
  // Comment authors resolve against the latest members without re-creating the editor.
  const membersRef = useRef({ members });
  membersRef.current = { members };
  const resolveUsers = useMemo(() => membersResolver(() => membersRef.current), []);
  const memberNames = useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);
  // Save state per note, shown on its tab. Notes without an entry are saved.
  const [saveStates, setSaveStates] = useState<ReadonlyMap<Uuid, SaveState>>(new Map());
  const searchRef = useRef<HTMLInputElement>(null);

  const report = useCallback((message: string) => setToast(message), []);
  const fail = useCallback((err: unknown) => report(errorMessage(err)), [report]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [toast]);

  // UI state saved in settings.
  useEffect(() => {
    getSettings()
      .then((s) => {
        setSidebarCollapsed(s[SIDEBAR_SETTING] === "true");
        // Tabs were one global list before workspaces could be switched; the first one inherits it.
        const legacy = props.workspaces[0]?.id === workspace.id ? s[TABS_SETTING] : undefined;
        setTabs(parseTabs(s[tabsSetting] ?? legacy));
        setExpanded(new Set(parseIdList(s[EXPANDED_SETTING])));
        setCollapsedSections(new Set(parseIdList(s[SECTIONS_SETTING]) as SectionId[]));
      })
      .catch(fail)
      .finally(() => setSettingsLoaded(true));
  }, [fail, tabsSetting, workspace.id, props.workspaces]);
  useSavedSetting(tabsSetting, serializeTabs(tabs), settingsLoaded, fail);
  useSavedSetting(EXPANDED_SETTING, JSON.stringify([...expanded]), settingsLoaded, fail);
  useSavedSetting(SECTIONS_SETTING, JSON.stringify([...collapsedSections]), settingsLoaded, fail);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((v) => {
      setSetting(SIDEBAR_SETTING, String(!v)).catch(fail);
      return !v;
    });
  }, [fail]);

  // In macOS full screen the traffic lights are gone, so the titlebar controls move to the
  // corner.
  useEffect(() => {
    const win = getCurrentWindow();
    const update = () => {
      win
        .isFullscreen()
        .then(setFullscreen)
        .catch(() => {});
    };
    update();
    const unlisten = win.onResized(update);
    return () => {
      void unlisten.then((f) => f());
    };
  }, []);

  const workspaceId = workspace.id;

  const reload = useCallback(async () => {
    if (!workspaceId) return;
    const [live, trashed, folderList, memberList, inboxList] = await Promise.all([
      listNotes(workspaceId, { kind: "all" }),
      listNotes(workspaceId, { kind: "trash" }),
      listFolders(workspaceId),
      listMembers(workspaceId),
      listInbox(workspaceId),
    ]);
    setNotes(live);
    setTrash(trashed);
    setFolders(folderList);
    setMembers(memberList);
    setInboxItems(inboxList);
    setLoaded(true);
  }, [workspaceId]);

  useEffect(() => {
    reload().catch(fail);
  }, [reload, fail]);

  useEffect(() => {
    if (!workspaceId) return;
    const unlisten = onNotesChanged((p) => {
      if (p.workspaceId === workspaceId) reload().catch(fail);
    });
    return () => {
      void unlisten.then((f) => f());
    };
  }, [workspaceId, reload, fail]);

  const noteMap = useMemo(() => {
    const map = new Map<Uuid, NoteMeta>();
    for (const n of trash) map.set(n.id, n);
    for (const n of notes) map.set(n.id, n);
    return map;
  }, [notes, trash]);
  const noteById = useCallback((id: Uuid) => noteMap.get(id), [noteMap]);
  const onSaveState = useCallback((noteId: Uuid, state: SaveState) => {
    setSaveStates((prev) => {
      if ((prev.get(noteId) ?? "saved") === state) return prev;
      const next = new Map(prev);
      if (state === "saved") next.delete(noteId);
      else next.set(noteId, state);
      return next;
    });
  }, []);
  const saveStateOf = useCallback((id: Uuid) => saveStates.get(id) ?? "saved", [saveStates]);

  // Tabs whose notes vanished (e.g. restored from an old setting) become empty.
  useEffect(() => {
    if (loaded && settingsLoaded) setTabs((t) => pruneTabs(t, (id) => noteMap.has(id)));
  }, [loaded, settingsLoaded, noteMap]);

  const tree = useMemo(() => buildTree(folders, notes), [folders, notes]);
  const pinned = useMemo(() => notes.filter((n) => n.pinned), [notes]);
  const folderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);

  const current = activeTab(tabs);
  const activeNote = current.noteId ? noteMap.get(current.noteId) : undefined;
  const activeNoteId = activeNote?.id ?? null;
  const activeFolder = activeNote ? effectiveFolder(activeNote, folderIds) : null;

  const expandTo = useCallback(
    (folderId: Uuid | null) => {
      const path = folderPath(folders, folderId);
      if (path.length === 0) return;
      setExpanded((prev) => {
        if (path.every((f) => prev.has(f.id))) return prev;
        const next = new Set(prev);
        for (const f of path) next.add(f.id);
        return next;
      });
    },
    [folders],
  );

  // Reveal the open note in the tree.
  useEffect(() => {
    if (activeNoteId) expandTo(activeFolder);
  }, [activeNoteId, activeFolder, expandTo]);

  // Search as you type.
  useEffect(() => {
    if (!workspaceId || query.trim() === "") {
      setHits(null);
      return;
    }
    const t = setTimeout(() => {
      search(workspaceId, query).then(setHits).catch(fail);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [workspaceId, query, fail]);

  // The Inbox also changes through the user's own replies; refresh it when the window regains
  // focus (other people's comments arrive with sync events in Fase 3).
  useEffect(() => {
    if (!workspaceId) return;
    const refresh = () => {
      listInbox(workspaceId).then(setInboxItems).catch(fail);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [workspaceId, fail]);

  const openInboxItem = useCallback(
    (item: InboxItem, inNewTab: boolean) => {
      // Until sync pushes other people's edits into open editors (Fase 3), reopen the note so a
      // comment that just arrived is visible.
      if (!inNewTab && item.noteId === activeNoteId) setEditorReload((n) => n + 1);
      setTabs((t) => (inNewTab ? openInNew(t, item.noteId) : openInActive(t, item.noteId)));
      setFocusThread((prev) => ({
        noteId: item.noteId,
        threadId: item.threadId,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      // Opening a thread reads all of it.
      const seen = inboxItems
        .filter((i) => !i.read && i.noteId === item.noteId && i.threadId === item.threadId)
        .map((i) => ({ noteId: i.noteId, commentId: i.commentId }));
      if (seen.length === 0) return;
      setInboxItems((list) =>
        list.map((i) =>
          i.noteId === item.noteId && i.threadId === item.threadId ? { ...i, read: true } : i,
        ),
      );
      markInboxRead(seen).catch(fail);
    },
    [inboxItems, activeNoteId, fail],
  );

  // Save everything before the window closes.
  useEffect(() => {
    const unlisten = getCurrentWindow().onCloseRequested(async () => {
      await flushAll();
    });
    return () => {
      void unlisten.then((f) => f());
    };
  }, []);

  const openNote = useCallback((noteId: Uuid, inNewTab: boolean) => {
    setTabs((t) => (inNewTab ? openInNew(t, noteId) : openInActive(t, noteId)));
  }, []);

  const create = useCallback(
    async (folderId: Uuid | null) => {
      if (!workspaceId) return;
      try {
        const note = await createNote(workspaceId, { folderId });
        setFreshNoteId(note.id);
        setNotes((list) => [...list, note]);
        openNote(note.id, false);
        expandTo(folderId);
        await reload();
      } catch (err) {
        fail(err);
      }
    },
    [workspaceId, openNote, expandTo, reload, fail],
  );

  const runMove = useCallback(
    (move: Move) => {
      if (!workspaceId) return;
      if (move.kind === "folder") {
        moveFolder(workspaceId, move.id, move.parentId, move.position)
          .then(() => expandTo(move.parentId))
          .catch(fail);
      } else {
        moveNote(move.id, move.folderId, move.position)
          .then(() => expandTo(move.folderId))
          .catch(fail);
      }
    },
    [workspaceId, expandTo, fail],
  );

  const trashNote = useCallback(
    (noteId: Uuid) => {
      deleteNote(noteId)
        .then(() => {
          setTabs((t) => dropNote(t, noteId));
          setClipboard((c) => (c?.item.id === noteId ? null : c));
          report("Moved to Trash.");
        })
        .catch(fail);
    },
    [fail, report],
  );

  const actions: NoteActions = useMemo(
    () => ({
      open: openNote,
      createNote: (folderId) => void create(folderId),
      createFolder: (parentId, name) => {
        if (!workspaceId) return;
        createFolder(workspaceId, name, parentId)
          .then(() => expandTo(parentId))
          .catch(fail);
      },
      renameFolder: (id, name) => {
        if (workspaceId) renameFolder(workspaceId, id, name).catch(fail);
      },
      deleteFolder: (id) => {
        if (!workspaceId) return;
        deleteFolder(workspaceId, id)
          .then(() => report("Folder deleted. Its notes and subfolders moved up a level."))
          .catch(fail);
      },
      move: runMove,
      duplicate: (noteId) => {
        const note = noteMap.get(noteId);
        if (!note) return;
        duplicateNote(noteId, effectiveFolder(note, folderIds))
          .then(() => report("Duplicated."))
          .catch(fail);
      },
      togglePin: (note) => {
        updateNoteMeta(note.id, { pinned: !note.pinned }).catch(fail);
      },
      trash: trashNote,
      cut: (item) => {
        setClipboard({ mode: "cut", item });
        report(`Cut. Select a folder and press ${MOD}V to move it there.`);
      },
      copy: (item) => {
        if (item.kind !== "note") return;
        setClipboard({ mode: "copy", item });
        report(`Copied. Select a folder and press ${MOD}V to paste a copy.`);
      },
      paste: (folderId) => {
        if (!clipboard) return;
        const { mode, item } = clipboard;
        if (mode === "copy") {
          duplicateNote(item.id, folderId)
            .then(() => expandTo(folderId))
            .catch(fail);
          return;
        }
        if (item.kind === "folder" && folderId !== null && isWithin(folders, item.id, folderId)) {
          report("A folder can't be moved into itself.");
          return;
        }
        setClipboard(null);
        runMove(
          item.kind === "folder"
            ? { kind: "folder", id: item.id, parentId: folderId, position: { kind: "last" } }
            : { kind: "note", id: item.id, folderId, position: { kind: "last" } },
        );
      },
      clipboard,
    }),
    [
      openNote,
      create,
      workspaceId,
      expandTo,
      fail,
      report,
      runMove,
      noteMap,
      folderIds,
      trashNote,
      clipboard,
      folders,
    ],
  );

  // Native menu commands (⌘N, ⌘T, ⌘W): see src-tauri/src/menu.rs.
  const menuHandler = useRef<(command: MenuCommand) => void>(() => {});
  menuHandler.current = (command) => {
    if (command === "new-note") void create(null);
    else if (command === "new-tab") setTabs((t) => openInNew(t));
    else if (command === "close-tab") setTabs((t) => closeTab(t, t.activeId));
  };
  useEffect(() => {
    const unlisten = onMenu((command) => menuHandler.current(command));
    return () => {
      void unlisten.then((f) => f());
    };
  }, []);

  // Keyboard: Cmd/Ctrl+F search, Cmd/Ctrl+\ sidebar, Ctrl+Tab / Cmd+Shift+[ ] switch tabs,
  // Cmd/Ctrl+1–9 jump to a tab.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault();
        setTabs((t) => cycleTab(t, e.shiftKey ? -1 : 1));
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (e.code === "Backslash" && !e.shiftKey) {
        e.preventDefault();
        toggleSidebar();
      } else if (e.shiftKey && (e.code === "BracketLeft" || e.code === "BracketRight")) {
        e.preventDefault();
        setTabs((t) => cycleTab(t, e.code === "BracketLeft" ? -1 : 1));
      } else if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        e.preventDefault();
        const n = Number(e.code.slice(5));
        setTabs((t) => {
          const tab = n === 9 ? t.tabs[t.tabs.length - 1] : t.tabs[n - 1];
          return tab ? { ...t, activeId: tab.id } : t;
        });
      } else if (!e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        if (sidebarCollapsed) toggleSidebar();
        requestAnimationFrame(() => {
          searchRef.current?.focus();
          searchRef.current?.select();
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar, sidebarCollapsed]);

  const patch = useCallback(
    (p: NotePatch) => {
      if (activeNoteId) updateNoteMeta(activeNoteId, p).catch(fail);
    },
    [activeNoteId, fail],
  );

  const restore = useCallback(
    (noteId: Uuid) => {
      restoreNote(noteId)
        .then((n) => report(`Restored “${displayTitle(n.title)}”.`))
        .catch(fail);
    },
    [fail, report],
  );

  const purge = useCallback(
    async (notes: NoteMeta[]) => {
      if (!workspaceId || notes.length === 0) return;
      const what =
        notes.length === 1 && notes[0]
          ? `“${displayTitle(notes[0].title)}”`
          : `${notes.length} notes`;
      try {
        const ok = await ask(`Delete ${what} permanently? This cannot be undone.`, {
          title: "Delete permanently",
          kind: "warning",
          okLabel: "Delete",
        });
        if (!ok) return;
        await purgeNotes(
          workspaceId,
          notes.map((n) => n.id),
        );
        report(`Deleted ${what} permanently.`);
      } catch (err) {
        fail(err);
      }
    },
    [workspaceId, report, fail],
  );

  const exportNote = useCallback(
    async (note: NoteMeta) => {
      try {
        await flushAll();
        const path = await save({
          title: "Export note as Markdown",
          defaultPath: markdownFileName(note.title),
          filters: [{ name: "Markdown", extensions: ["md"] }],
        });
        if (!path) return;
        const contents = noteToMarkdown(note.title, await loadDoc(note.id));
        const { dir, name } = splitPath(path);
        const ids = referencedAttachments(contents);
        const linked = linkAttachments(
          [{ path: name, contents }],
          ids.length > 0 ? await getAttachments(ids) : [],
          "",
        );
        await writeExportFiles(dir, linked.files, linked.copies);
        report(`Exported to ${name}.`);
      } catch (err) {
        fail(err);
      }
    },
    [report, fail],
  );

  const exportAll = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const dir = await open({ title: "Choose where to export all notes", directory: true });
      if (typeof dir !== "string") return;
      await flushAll();
      const all = await listNotes(workspaceId, { kind: "all" });
      const states = new Map<string, Uint8Array>();
      for (const n of all) states.set(n.id, await loadDoc(n.id));
      const day = new Date().toISOString().slice(0, 10);
      const root = `notetice export ${day}`;
      const files = workspaceExportFiles(all, folders, states, root);
      const ids = referencedAttachments(files.map((f) => f.contents).join("\n"));
      const linked = linkAttachments(files, ids.length > 0 ? await getAttachments(ids) : [], root);
      const count = await writeExportFiles(dir, linked.files, linked.copies);
      report(`Exported ${count === 1 ? "1 note" : `${count} notes`} to “${root}”.`);
    } catch (err) {
      fail(err);
    }
  }, [workspaceId, folders, report, fail]);

  const onExpanded = useCallback((id: Uuid, isOpen: boolean) => {
    setExpanded((prev) => {
      if (prev.has(id) === isOpen) return prev;
      const next = new Set(prev);
      if (isOpen) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const onSection = useCallback((id: SectionId, isOpen: boolean) => {
    setCollapsedSections((prev) => {
      if (!prev.has(id) === isOpen) return prev;
      const next = new Set(prev);
      if (isOpen) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const unread = inboxItems.filter((i) => !i.read).length;

  const showInbox = useCallback(() => {
    if (sidebarCollapsed) toggleSidebar();
    setInboxSignal((n) => n + 1);
  }, [sidebarCollapsed, toggleSidebar]);

  const breadcrumb = activeNote && (
    <nav className="breadcrumb" aria-label="Location">
      {activeNote.deletedAt !== null ? (
        <span>Trash</span>
      ) : (
        folderPath(folders, activeFolder).map((f) => (
          <span key={f.id} className="crumb">
            {f.name}
          </span>
        ))
      )}
    </nav>
  );

  return (
    <div
      className="app"
      data-platform={IS_MAC ? "mac" : "other"}
      data-fullscreen={fullscreen ? "" : undefined}
      data-sidebar={sidebarCollapsed ? "collapsed" : "open"}
    >
      <div className="pane-slot" inert={sidebarCollapsed}>
        <Sidebar
          workspaceName={workspace.name}
          workspaces={props.workspaces}
          workspaceId={workspace.id}
          onSwitchWorkspace={props.onSwitchWorkspace}
          onNewWorkspace={() => setNamingWorkspace(true)}
          query={query}
          onQuery={setQuery}
          hits={hits}
          searchRef={searchRef}
          tree={tree}
          folders={folders}
          pinned={pinned}
          inbox={inboxItems}
          members={memberNames}
          memberList={members}
          me={me}
          userName={props.profile.name}
          onOpenInbox={openInboxItem}
          onRename={() => setRenaming(true)}
          trash={trash}
          activeNoteId={activeNoteId}
          expanded={expanded}
          onExpanded={onExpanded}
          collapsedSections={collapsedSections}
          onSection={onSection}
          inboxSignal={inboxSignal}
          actions={actions}
          onRestore={restore}
          onPurge={(note) => void purge([note])}
          onEmptyTrash={() => void purge(trash)}
          onExportAll={() => void exportAll()}
        />
      </div>
      <main className="main-pane">
        <TabBar
          tabs={tabs.tabs}
          activeId={tabs.activeId}
          noteById={noteById}
          saveStateOf={saveStateOf}
          onActivate={(id) => setTabs((t) => ({ ...t, activeId: id }))}
          onClose={(id) => setTabs((t) => closeTab(t, id))}
          onNew={() => setTabs((t) => openInNew(t))}
        />
        {activeNote ? (
          <NoteEditor
            key={`${activeNote.id}:${editorReload}`}
            note={activeNote}
            autoFocusTitle={activeNote.id === freshNoteId}
            onPatch={patch}
            onDelete={() => trashNote(activeNote.id)}
            onRestore={() => restore(activeNote.id)}
            onPurge={() => void purge([activeNote])}
            onError={report}
            onSaveState={onSaveState}
            user={{ id: me, name: props.profile.name }}
            resolveUsers={resolveUsers}
            focusThread={focusThread?.noteId === activeNote.id ? focusThread : null}
            toolbarStart={breadcrumb}
            toolbarExtra={
              <button
                type="button"
                className="icon-button"
                aria-label="Export as Markdown"
                title="Export as Markdown"
                onClick={() => void exportNote(activeNote)}
              >
                <Download size={16} aria-hidden="true" />
              </button>
            }
          />
        ) : (
          <div className="editor-pane" id="editor-panel" role="tabpanel" aria-label="New tab">
            <div className="editor-empty">
              <p>{loaded ? "Open a note from the sidebar, or start a new one." : "Loading…"}</p>
              <p>
                <kbd>{MOD}N</kbd> New note · <kbd>{MOD}T</kbd> New tab · <kbd>{MOD}F</kbd> Search
              </p>
            </div>
          </div>
        )}
      </main>
      {/* Window controls: right of the macOS traffic lights (top-left corner in full screen);
          they stay put when the sidebar hides. */}
      <div className="titlebar-controls">
        <button
          type="button"
          className="icon-button titlebar-button"
          aria-label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
          aria-expanded={!sidebarCollapsed}
          title={`${sidebarCollapsed ? "Show" : "Hide"} sidebar (${MOD}\\)`}
          onClick={toggleSidebar}
        >
          <PanelLeft size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-button titlebar-button"
          aria-label={unread > 0 ? `Inbox, ${unread} unread` : "Inbox"}
          title="Inbox"
          onClick={showInbox}
        >
          <Inbox size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-button titlebar-button"
          aria-label="New note"
          title={`New note (${MOD}N)`}
          onClick={() => void create(null)}
        >
          <SquarePen size={16} aria-hidden="true" />
        </button>
      </div>
      {renaming && (
        <div className="name-overlay">
          <NameSheet
            initial={props.profile.name}
            onCancel={() => setRenaming(false)}
            onSave={async (name) => {
              props.onProfile(await setProfile(name));
              setRenaming(false);
              report("Name changed.");
            }}
          />
        </div>
      )}
      {namingWorkspace && (
        <div className="name-overlay">
          <NameSheet
            initial=""
            text={{
              title: "New workspace",
              help: "A workspace keeps its own notes, folders and people. You can switch between them from the name at the top of the sidebar.",
              label: "Workspace name",
              save: "Create",
            }}
            onCancel={() => setNamingWorkspace(false)}
            onSave={props.onCreateWorkspace}
          />
        </div>
      )}
      <div className="toast-region" aria-live="polite">
        {toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )}
      </div>
    </div>
  );
}
