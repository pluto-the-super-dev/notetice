import {
  Check,
  ChevronRight,
  FileDown,
  FilePlus,
  FileText,
  FolderPlus,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  UserRound,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { displayTitle, formatNoteDate } from "../lib/format";
import type { Folder, Member, Workspace } from "../lib/ipc";
import { type InboxItem, type NoteMeta, type SearchHit, splitSnippet, type Uuid } from "../lib/ipc";
import type { TreeNode } from "../lib/tree";
import { ContextMenu, type MenuEntry } from "./ContextMenu";
import { InboxList } from "./InboxList";
import { LogoMark } from "./LogoMark";
import { type AddingFolder, NoteTree } from "./NoteTree";
import { MOD, type NoteActions, noteMenu } from "./noteActions";

export type SectionId = "pinned" | "inbox" | "folders";

interface SidebarProps {
  workspaceName: string;
  workspaces: Workspace[];
  workspaceId: Uuid;
  onSwitchWorkspace: (id: Uuid) => void;
  onNewWorkspace: () => void;
  query: string;
  onQuery: (query: string) => void;
  hits: SearchHit[] | null;
  searchRef: RefObject<HTMLInputElement | null>;
  tree: TreeNode[];
  folders: Folder[];
  pinned: NoteMeta[];
  /** Comments from other people that concern the user. */
  inbox: InboxItem[];
  members: ReadonlyMap<Uuid, string>;
  memberList: Member[];
  me: Uuid;
  /** The user's own display name, shown on the workspace row. */
  userName: string;
  onOpenInbox: (item: InboxItem, inNewTab: boolean) => void;
  onRename: () => void;
  trash: NoteMeta[];
  activeNoteId: Uuid | null;
  expanded: ReadonlySet<Uuid>;
  onExpanded: (id: Uuid, open: boolean) => void;
  collapsedSections: ReadonlySet<SectionId>;
  onSection: (id: SectionId, open: boolean) => void;
  /** Bumped by the titlebar Inbox button: reveal and focus the Inbox section. */
  inboxSignal: number;
  actions: NoteActions;
  onRestore: (noteId: Uuid) => void;
  onPurge: (note: NoteMeta) => void;
  onEmptyTrash: () => void;
  onExportAll: () => void;
}

type MenuState = { x: number; y: number; label: string; items: MenuEntry[] };

/** Moves focus between the buttons of a list with the arrow keys. */
function arrowNav(e: KeyboardEvent<HTMLElement>, selector: string): boolean {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return false;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(selector));
  const i = items.indexOf(document.activeElement as HTMLElement);
  const next = items[i + (e.key === "ArrowDown" ? 1 : -1)];
  if (!next) return false;
  e.preventDefault();
  next.focus();
  return true;
}

export function Sidebar(props: SidebarProps) {
  const { query, onQuery, searchRef, actions, collapsedSections, onSection } = props;
  const [adding, setAdding] = useState<AddingFolder | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [panel, setPanel] = useState<{ kind: "trash" | "profile"; anchor: DOMRect } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closePanel = useCallback(() => setPanel(null), []);
  const resultsRef = useRef<HTMLUListElement>(null);
  const inboxRef = useRef<HTMLElement>(null);
  const searching = query.trim() !== "";

  // Titlebar Inbox button: leave search, open the section, then (once it has rendered) bring
  // it into view and focus its first note.
  const { inboxSignal } = props;
  const revealInbox = useRef(false);
  useEffect(() => {
    if (inboxSignal === 0) return;
    revealInbox.current = true;
    onSection("inbox", true);
    onQuery("");
  }, [inboxSignal, onSection, onQuery]);
  useEffect(() => {
    const section = inboxRef.current;
    if (!revealInbox.current || !section) return;
    revealInbox.current = false;
    section.scrollIntoView({ block: "nearest" });
    (
      section.querySelector<HTMLElement>(".note-link") ??
      section.querySelector<HTMLElement>(".section-toggle")
    )?.focus();
  });

  const noteContextMenu = (e: React.MouseEvent, note: NoteMeta) => {
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      label: displayTitle(note.title),
      items: noteMenu(note, actions),
    });
  };

  const noteLinks = (notes: NoteMeta[], empty: string) =>
    notes.length === 0 ? (
      <p className="section-empty">{empty}</p>
    ) : (
      <ul className="note-links" onKeyDown={(e) => arrowNav(e, ".note-link")}>
        {notes.map((note) => (
          <li key={note.id}>
            <button
              type="button"
              className="note-link"
              aria-current={note.id === props.activeNoteId ? "page" : undefined}
              onClick={(e) => actions.open(note.id, e.metaKey || e.ctrlKey)}
              onAuxClick={(e) => {
                if (e.button === 1) actions.open(note.id, true);
              }}
              onContextMenu={(e) => noteContextMenu(e, note)}
            >
              <FileText size={16} aria-hidden="true" />
              <span className={note.title.trim() ? "note-link-title" : "note-link-title untitled"}>
                {displayTitle(note.title)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    );

  const section = (
    id: SectionId,
    label: string,
    count: number | null,
    body: ReactNode,
    extra?: ReactNode,
    ref?: RefObject<HTMLElement | null>,
  ) => {
    const open = !collapsedSections.has(id);
    const headingId = `section-${id}`;
    return (
      <section className="section" aria-labelledby={headingId} ref={ref}>
        <div className="section-head">
          <button
            type="button"
            id={headingId}
            className="section-toggle"
            aria-expanded={open}
            onClick={() => onSection(id, !open)}
          >
            <ChevronRight size={12} aria-hidden="true" className="section-chevron" />
            <span>{label}</span>
            {count !== null && count > 0 && <span className="section-count">{count}</span>}
          </button>
          {extra}
        </div>
        {open && body}
      </section>
    );
  };

  const hits = props.hits;
  return (
    <aside className="sidebar">
      <div className="titlebar-strip" data-tauri-drag-region />
      <button
        type="button"
        className="brand"
        title="Switch workspace"
        aria-label={`${props.workspaceName}. Switch workspace`}
        aria-haspopup="menu"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setMenu({
            x: rect.left,
            y: rect.bottom + 4,
            label: "Workspaces",
            items: [
              ...props.workspaces.map(
                (ws): MenuEntry => ({
                  label: ws.name,
                  icon:
                    ws.id === props.workspaceId ? (
                      <Check size={16} aria-hidden="true" />
                    ) : undefined,
                  onSelect: () => props.onSwitchWorkspace(ws.id),
                }),
              ),
              "separator",
              {
                label: "New workspace…",
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: props.onNewWorkspace,
              },
            ],
          });
        }}
      >
        <span className="brand-mark">
          <LogoMark size={18} />
        </span>
        <span className="brand-name">{props.workspaceName}</span>
      </button>

      <search className="search">
        <Search size={16} aria-hidden="true" />
        <input
          ref={searchRef}
          type="search"
          value={query}
          placeholder="Search notes"
          aria-label="Search notes"
          aria-keyshortcuts="Meta+F"
          aria-controls={searching ? "search-results" : undefined}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              onQuery("");
              e.currentTarget.blur();
            } else if (e.key === "ArrowDown" && hits?.length) {
              e.preventDefault();
              resultsRef.current?.querySelector<HTMLElement>(".result")?.focus();
            } else if (e.key === "Enter" && hits?.[0]) {
              e.preventDefault();
              actions.open(hits[0].note.id, e.metaKey || e.ctrlKey);
            }
          }}
        />
        <span className="search-hint" aria-hidden="true">
          {MOD}F
        </span>
      </search>

      <div className="sidebar-scroll">
        {searching ? (
          <section className="section" aria-labelledby="results-heading">
            <h2 className="section-heading" id="results-heading">
              {hits === null
                ? "Searching…"
                : hits.length === 1
                  ? "1 result"
                  : `${hits.length} results`}
            </h2>
            {hits !== null && hits.length === 0 ? (
              <p className="section-empty">No notes match “{query.trim()}”.</p>
            ) : (
              <ul
                id="search-results"
                className="results"
                ref={resultsRef}
                onKeyDown={(e) => {
                  if (arrowNav(e, ".result")) return;
                  if (e.key === "ArrowUp" || e.key === "Escape") {
                    e.preventDefault();
                    searchRef.current?.focus();
                  }
                }}
              >
                {(hits ?? []).map((hit) => (
                  <li key={hit.note.id}>
                    <button
                      type="button"
                      className="result"
                      aria-current={hit.note.id === props.activeNoteId ? "page" : undefined}
                      onClick={(e) => actions.open(hit.note.id, e.metaKey || e.ctrlKey)}
                      onContextMenu={(e) => noteContextMenu(e, hit.note)}
                    >
                      <span
                        className={hit.note.title.trim() ? "result-title" : "result-title untitled"}
                      >
                        {displayTitle(hit.note.title)}
                      </span>
                      {hit.snippet && (
                        <span className="result-snippet">
                          {splitSnippet(hit.snippet).map((part, i) =>
                            part.match ? (
                              // biome-ignore lint/suspicious/noArrayIndexKey: parts are positional
                              <mark key={i}>{part.text}</mark>
                            ) : (
                              // biome-ignore lint/suspicious/noArrayIndexKey: parts are positional
                              <span key={i}>{part.text}</span>
                            ),
                          )}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : (
          <>
            {props.pinned.length > 0 &&
              section("pinned", "Pinned", null, noteLinks(props.pinned, "No pinned notes."))}
            {section(
              "inbox",
              "Inbox",
              props.inbox.filter((i) => !i.read).length,
              <InboxList
                items={props.inbox}
                members={props.members}
                me={props.me}
                onOpen={props.onOpenInbox}
              />,
              undefined,
              inboxRef,
            )}
            {section(
              "folders",
              "Notes",
              null,
              <NoteTree
                tree={props.tree}
                folders={props.folders}
                expanded={props.expanded}
                onExpanded={props.onExpanded}
                activeNoteId={props.activeNoteId}
                actions={actions}
                adding={adding}
                onAdding={setAdding}
                labelledBy="section-folders"
              />,
              <span className="section-actions">
                <button
                  type="button"
                  className="icon-button on-ink"
                  aria-label="New folder"
                  title="New folder"
                  onClick={() => {
                    onSection("folders", true);
                    setAdding({ parentId: null });
                  }}
                >
                  <FolderPlus size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-button on-ink"
                  aria-label="New note"
                  title={`New note (${MOD}N)`}
                  onClick={() => actions.createNote(null)}
                >
                  <FilePlus size={14} aria-hidden="true" />
                </button>
              </span>,
            )}
          </>
        )}
      </div>

      <div className="nav nav-bottom">
        <button
          type="button"
          className="nav-item"
          aria-expanded={panel?.kind === "profile"}
          aria-haspopup="dialog"
          onClick={(e) => {
            const anchor = e.currentTarget.getBoundingClientRect();
            setPanel((p) => (p?.kind === "profile" ? null : { kind: "profile", anchor }));
          }}
        >
          <UserRound size={16} aria-hidden="true" />
          <span className="nav-label">Profile</span>
        </button>
        <button
          type="button"
          className="nav-item"
          aria-expanded={panel?.kind === "trash"}
          aria-haspopup="dialog"
          onClick={(e) => {
            const anchor = e.currentTarget.getBoundingClientRect();
            setPanel((p) => (p?.kind === "trash" ? null : { kind: "trash", anchor }));
          }}
        >
          <Trash2 size={16} aria-hidden="true" />
          <span className="nav-label">Trash</span>
          {props.trash.length > 0 && <span className="nav-count">{props.trash.length}</span>}
        </button>
        <button type="button" className="nav-item" onClick={props.onExportAll}>
          <FileDown size={16} aria-hidden="true" />
          <span className="nav-label">Export all as Markdown</span>
        </button>
        {panel?.kind === "profile" && (
          <ProfilePanel
            anchor={panel.anchor}
            me={props.me}
            userName={props.userName}
            members={props.memberList}
            onRename={() => {
              closePanel();
              props.onRename();
            }}
            onClose={closePanel}
          />
        )}
        {panel?.kind === "trash" && (
          <TrashPanel
            anchor={panel.anchor}
            notes={props.trash}
            activeNoteId={props.activeNoteId}
            onOpen={(id, inNewTab) => actions.open(id, inNewTab)}
            onRestore={props.onRestore}
            onPurge={props.onPurge}
            onEmptyTrash={props.onEmptyTrash}
            onClose={closePanel}
          />
        )}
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
    </aside>
  );
}

/** Closes a popover panel on an outside click, and returns focus where it came from. */
function useDismiss(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Element;
      // The Trash button toggles the panel itself.
      if (!ref.current?.contains(target) && !target.closest?.("[aria-haspopup='dialog']")) {
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      const lost = document.activeElement === document.body || document.activeElement === null;
      if (lost && returnTo?.isConnected) returnTo.focus();
    };
  }, [ref, onClose]);
}

/** Who you are and who shares this workspace, above the Profile button. */
function ProfilePanel(props: {
  anchor: DOMRect;
  me: Uuid;
  userName: string;
  members: Member[];
  onRename: () => void;
  onClose: () => void;
}) {
  const { onClose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  useDismiss(ref, onClose);

  return (
    <div
      ref={ref}
      className="trash-panel"
      style={{ left: props.anchor.left, bottom: window.innerHeight - props.anchor.top + 8 }}
      role="dialog"
      aria-label="Profile"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="trash-panel-head">
        <h2 className="trash-panel-title">{props.userName}</h2>
        <span className="trash-panel-note">Your name on notes and comments.</span>
        <button type="button" className="button trash-empty" onClick={props.onRename}>
          Change name
        </button>
      </div>
      <div className="profile-id">
        <span className="trash-panel-note">User ID</span>
        <code>{props.me}</code>
        <button
          type="button"
          className="button"
          onClick={() => {
            void navigator.clipboard.writeText(props.me).then(() => setCopied(true));
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="trash-panel-head">
        <h3 className="trash-panel-title">People in this workspace</h3>
      </div>
      <ul className="trash-list">
        {props.members.map((m) => (
          <li key={m.id} className="trash-row">
            <span className="trash-title">
              {m.name}
              {m.id === props.me ? " (you)" : ""}
            </span>
            {m.isOwner && <span className="trash-date">Owner</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Trashed notes, above the Trash button. Opening one shows it read-only with Restore. */
function TrashPanel(props: {
  anchor: DOMRect;
  notes: NoteMeta[];
  activeNoteId: Uuid | null;
  onOpen: (noteId: Uuid, inNewTab: boolean) => void;
  onRestore: (noteId: Uuid) => void;
  onPurge: (note: NoteMeta) => void;
  onEmptyTrash: () => void;
  onClose: () => void;
}) {
  const { onClose } = props;
  const ref = useRef<HTMLDivElement>(null);

  useDismiss(ref, onClose);

  return (
    <div
      ref={ref}
      className="trash-panel"
      style={{ left: props.anchor.left, bottom: window.innerHeight - props.anchor.top + 8 }}
      role="dialog"
      aria-label="Trash"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        } else {
          arrowNav(e, ".trash-open");
        }
      }}
    >
      <div className="trash-panel-head">
        <h2 className="trash-panel-title">Trash</h2>
        <span className="trash-panel-note">Restore a note to edit it again.</span>
        {props.notes.length > 0 && (
          <button type="button" className="button trash-empty" onClick={props.onEmptyTrash}>
            Empty trash
          </button>
        )}
      </div>
      {props.notes.length === 0 ? (
        <p className="trash-panel-empty">Trash is empty.</p>
      ) : (
        <ul className="trash-list">
          {props.notes.map((note) => (
            <li key={note.id} className="trash-row">
              <button
                type="button"
                className="trash-open"
                aria-current={note.id === props.activeNoteId ? "page" : undefined}
                onClick={(e) => props.onOpen(note.id, e.metaKey || e.ctrlKey)}
              >
                <span className={note.title.trim() ? "trash-title" : "trash-title untitled"}>
                  {displayTitle(note.title)}
                </span>
                <time
                  className="trash-date"
                  dateTime={new Date(note.deletedAt ?? note.updatedAt).toISOString()}
                >
                  {formatNoteDate(note.deletedAt ?? note.updatedAt)}
                </time>
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`Restore ${displayTitle(note.title)}`}
                title="Restore"
                onClick={() => props.onRestore(note.id)}
              >
                <RotateCcw size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={`Delete ${displayTitle(note.title)} permanently`}
                title="Delete permanently"
                onClick={() => props.onPurge(note)}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
