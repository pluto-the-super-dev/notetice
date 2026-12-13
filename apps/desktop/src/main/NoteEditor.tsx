import "@blocknote/mantine/style.css";
import type { BlockNoteEditor, User } from "@blocknote/core";
import { CommentsExtension } from "@blocknote/core/comments";
import { withCollaboration } from "@blocknote/core/yjs";
import { BlockNoteView, type Theme } from "@blocknote/mantine";
import {
  FloatingComposerController,
  SuggestionMenuController,
  useCreateBlockNote,
} from "@blocknote/react";
import { MessageSquare, Pin, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { attachmentUrl, resolveFileUrl } from "../lib/attachments";
import {
  type NoteMeta,
  type NotePatch,
  saveAttachment,
  type Uuid,
  updateNoteMeta,
} from "../lib/ipc";
import { NoteSync, type SaveState } from "../lib/noteSync";
import { registerFlush } from "../lib/pendingWrites";
import {
  isPageThread as isPageThreadData,
  liveThreads,
  NoteThreadStore,
  THREADS_MAP,
} from "../lib/threadStore";
import { MarginThreads } from "./MarginThreads";
import { PageComments } from "./PageComments";
import { RegMark } from "./RegMark";
import { SlashMenu } from "./SlashMenu";

const TITLE_SAVE_DELAY_MS = 400;

interface NoteEditorProps {
  note: NoteMeta;
  autoFocusTitle: boolean;
  onPatch: (patch: NotePatch) => void;
  onDelete: () => void;
  onRestore: () => void;
  onPurge: () => void;
  onError: (message: string) => void;
  toolbarExtra?: React.ReactNode;
  toolbarStart?: React.ReactNode;
  /** Reports this note's save state, including after the editor closes. */
  onSaveState?: (noteId: Uuid, state: SaveState) => void;
  /** The local user, the author of new comments. */
  user: { id: Uuid; name: string };
  /** Looks up comment authors (workspace members). */
  resolveUsers: (ids: string[]) => Promise<User[]>;
  /** A thread to bring into view (from the Inbox); `nonce` repeats the request. */
  focusThread: { threadId: string; nonce: number } | null;
}

/** Selected thread from a focus request, cleared once handled elsewhere. */
type FocusThread = NoteEditorProps["focusThread"];

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String(err.message);
  return String(err);
}

export function NoteEditor(props: NoteEditorProps) {
  const { note, onError } = props;
  const [sync, setSync] = useState<NoteSync | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [contentState, setContentState] = useState<SaveState>("saved");
  const titleState = useTitle(note, onError);
  const editorRef = useRef<BlockNoteEditor | null>(null);
  const trashed = note.deletedAt !== null;
  const titleRowRef = useRef<HTMLDivElement>(null);
  const titleVisible = useInView(titleRowRef);
  // Latest callback, without re-opening the document when it changes.
  const reportRef = useRef(props.onSaveState);
  reportRef.current = props.onSaveState;
  const userId = props.user.id;
  const threadStore = useMemo(
    () => (sync ? new NoteThreadStore(userId, sync.doc.getMap(THREADS_MAP)) : null),
    [sync, userId],
  );
  const counts = useCommentCount(threadStore);
  const commentCount = counts.total;
  const [marginOpen, setMarginOpen] = useMarginOpen();
  const showMargin = marginOpen && counts.inline > 0;

  useEffect(() => {
    let alive = true;
    let opened: NoteSync | null = null;
    let unregister = () => {};
    let unsubscribe = () => {};
    NoteSync.open(note.id)
      .then((s) => {
        if (!alive) {
          void s.close();
          return;
        }
        opened = s;
        unregister = registerFlush(() => s.flush());
        unsubscribe = s.subscribe(setContentState);
        setSync(s);
      })
      .catch((err: unknown) => setLoadError(errorMessage(err)));
    return () => {
      alive = false;
      unsubscribe();
      unregister();
      opened
        ?.close()
        .then(() => reportRef.current?.(note.id, "saved"))
        .catch((err: unknown) => {
          reportRef.current?.(note.id, "error");
          onError(`Could not save the note: ${errorMessage(err)}`);
        });
    };
  }, [note.id, onError]);

  const saveState: SaveState =
    contentState === "error" || titleState.state === "error"
      ? "error"
      : contentState === "pending" || titleState.state === "pending"
        ? "pending"
        : "saved";

  useEffect(() => {
    reportRef.current?.(note.id, saveState);
  }, [note.id, saveState]);

  return (
    <article
      className="editor-pane"
      id="editor-panel"
      role="tabpanel"
      aria-label={note.title || "Untitled note"}
    >
      <div className="editor-toolbar" data-tauri-drag-region>
        <div className="toolbar-actions toolbar-start">
          {props.toolbarStart}
          {/* The title's mark scrolls away with it; keep the save state in view. */}
          {!trashed && !titleVisible && <RegMark state={saveState} size={16} announce={false} />}
        </div>
        <div className="toolbar-actions">
          {trashed ? (
            <>
              <button type="button" className="button" onClick={props.onRestore}>
                <RotateCcw size={16} aria-hidden="true" />
                Restore
              </button>
              <button type="button" className="button" onClick={props.onPurge}>
                <Trash2 size={16} aria-hidden="true" />
                Delete permanently
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="icon-button comment-count"
                aria-pressed={counts.inline > 0 ? marginOpen : undefined}
                aria-label={
                  commentCount === 0
                    ? "Add a comment to this note"
                    : counts.inline > 0
                      ? `${marginOpen ? "Hide" : "Show"} comments in the margin (${commentCount} open)`
                      : `Comments: ${commentCount} open`
                }
                title={
                  commentCount === 0
                    ? "Add a comment"
                    : counts.inline > 0
                      ? marginOpen
                        ? "Hide comments"
                        : "Show comments"
                      : "Comments"
                }
                // Inline comments live in the margin, so this button shows or hides them; a note
                // with only page comments still jumps to them.
                onClick={() =>
                  counts.inline > 0
                    ? setMarginOpen(!marginOpen)
                    : showPageComments(commentCount === 0)
                }
              >
                <MessageSquare size={16} aria-hidden="true" />
                {commentCount > 0 && <span className="comment-count-number">{commentCount}</span>}
              </button>
              <button
                type="button"
                className="icon-button"
                aria-pressed={note.pinned}
                aria-label={note.pinned ? "Unpin" : "Pin"}
                title={note.pinned ? "Unpin" : "Pin"}
                onClick={() => props.onPatch({ pinned: !note.pinned })}
              >
                <Pin size={16} aria-hidden="true" />
              </button>
              {props.toolbarExtra}
              <button
                type="button"
                className="icon-button danger"
                aria-label="Move to Trash"
                title="Move to Trash"
                onClick={props.onDelete}
              >
                <Trash2 size={16} aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>

      {trashed && (
        <p className="trash-banner" role="note">
          This note is in the Trash. Restore it to edit.
        </p>
      )}

      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer convenience; the editor itself is keyboard reachable */}
      <div
        className="editor-scroll"
        onMouseDown={(e) => {
          if (!trashed) focusEndOnClickBelow(e, editorRef.current);
        }}
      >
        <div className={showMargin ? "editor-sheet has-margin" : "editor-sheet"}>
          <div className="title-row" ref={titleRowRef}>
            {!trashed && <RegMark state={saveState} />}
            <textarea
              className="title-input"
              rows={1}
              value={titleState.title}
              placeholder="Untitled"
              aria-label="Title"
              readOnly={trashed}
              // biome-ignore lint/a11y/noAutofocus: a new note starts with its title
              autoFocus={props.autoFocusTitle}
              onChange={(e) => titleState.setTitle(e.target.value.replace(/\n/g, " "))}
              onBlur={() => void titleState.flush()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || (e.key === "ArrowDown" && !e.shiftKey)) {
                  e.preventDefault();
                  editorRef.current?.focus();
                }
              }}
            />
          </div>
          {loadError ? (
            <p className="editor-error" role="alert">
              This note could not be opened: {loadError}
            </p>
          ) : sync && threadStore ? (
            <BlockEditor
              sync={sync}
              editable={!trashed}
              editorRef={editorRef}
              workspaceId={note.workspaceId}
              onError={onError}
              threadStore={threadStore}
              user={props.user}
              resolveUsers={props.resolveUsers}
              focusThread={props.focusThread}
              marginOpen={marginOpen}
              onOpenMargin={() => setMarginOpen(true)}
            />
          ) : null}
        </div>
      </div>
    </article>
  );
}

/** Scrolls to the note's page comments; optionally opens the "Add a comment" field. */
function showPageComments(compose: boolean) {
  const section = document.getElementById("page-comments");
  section?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  if (compose) section?.querySelector<HTMLButtonElement>("[data-page-comment-add]")?.click();
  else section?.querySelector<HTMLElement>(".page-thread")?.focus();
}

/** Open (unresolved, not deleted) threads of a note, inline and page-level. */
function useCommentCount(store: NoteThreadStore | null): { total: number; inline: number } {
  const [count, setCount] = useState({ total: 0, inline: 0 });
  useEffect(() => {
    if (!store) return;
    const update = (threads: ReturnType<NoteThreadStore["getThreads"]>) => {
      const open = (page: boolean) => liveThreads(threads, page).filter((t) => !t.resolved).length;
      const inline = open(false);
      setCount({ total: inline + open(true), inline });
    };
    update(store.getThreads());
    return store.subscribe(update);
  }, [store]);
  return count;
}

const MARGIN_SETTING = "ui.comments_margin";

/** Whether the margin comment column is shown; remembered across notes and restarts. */
function useMarginOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => localStorage.getItem(MARGIN_SETTING) !== "closed");
  return [
    open,
    (value) => {
      localStorage.setItem(MARGIN_SETTING, value ? "open" : "closed");
      setOpen(value);
    },
  ];
}

/**
 * Clicking the empty space below the content puts the caret on the last line, like Notion:
 * an empty last paragraph is reused, otherwise a new paragraph is added.
 */
function focusEndOnClickBelow(e: React.MouseEvent<HTMLElement>, editor: BlockNoteEditor | null) {
  if (!editor || e.button !== 0) return;
  // Only the empty sheet itself counts. Menus, popovers, and toolbars rendered by BlockNote sit
  // on top of this area, so a click on them must never be treated as a click below the note.
  const target = e.target as HTMLElement;
  if (target !== e.currentTarget && !target.classList.contains("editor-sheet")) return;
  const content = e.currentTarget.querySelector(".bn-editor");
  if (!content || e.clientY <= content.getBoundingClientRect().bottom) return;
  e.preventDefault();
  const last = editor.document.at(-1);
  if (!last) return;
  const lastIsEmptyParagraph =
    last.type === "paragraph" &&
    Array.isArray(last.content) &&
    last.content.length === 0 &&
    last.children.length === 0;
  const block = lastIsEmptyParagraph
    ? last
    : editor.insertBlocks([{ type: "paragraph" }], last, "after")[0];
  if (!block) return;
  editor.setTextCursorPosition(block, "end");
  editor.focus();
}

/** Title edits are saved after a short pause, on blur, and before the window closes. */
/** Whether an element is at least partly visible in its scroll container. */
function useInView(ref: React.RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setVisible(entry.isIntersecting);
      },
      { root: el.closest(".editor-scroll") },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return visible;
}

function useTitle(note: NoteMeta, onError: (message: string) => void) {
  const [title, setTitleValue] = useState(note.title);
  const [state, setState] = useState<SaveState>("saved");
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const value = pending.current;
    if (value === null) return;
    pending.current = null;
    try {
      await updateNoteMeta(note.id, { title: value });
      if (pending.current === null) setState("saved");
    } catch (err) {
      pending.current ??= value;
      setState("error");
      onError(`Could not save the title: ${errorMessage(err)}`);
    }
  }, [note.id, onError]);

  useEffect(() => registerFlush(flush), [flush]);
  useEffect(() => () => void flush(), [flush]);

  const setTitle = (value: string) => {
    setTitleValue(value);
    pending.current = value;
    setState("pending");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), TITLE_SAVE_DELAY_MS);
  };

  return { title, setTitle, state, flush };
}

export const LIGHT_THEME: Theme = {
  colors: {
    editor: { text: "var(--text)", background: "var(--stock)" },
    menu: { text: "var(--text)", background: "var(--stock-raised)" },
    tooltip: { text: "var(--stock)", background: "var(--text)" },
    hovered: { text: "var(--text)", background: "var(--stock-sunk)" },
    selected: { text: "var(--on-accent)", background: "var(--accent)" },
    disabled: { text: "var(--text-muted)", background: "var(--stock-sunk)" },
    shadow: "var(--shadow-color)",
    border: "var(--rule)",
    sideMenu: "var(--text-muted)",
  },
  borderRadius: 6,
  fontFamily: "var(--font-text)",
};

function BlockEditor(props: {
  sync: NoteSync;
  editable: boolean;
  editorRef: React.RefObject<BlockNoteEditor | null>;
  workspaceId: Uuid;
  onError: (message: string) => void;
  threadStore: NoteThreadStore;
  user: { id: Uuid; name: string };
  resolveUsers: (ids: string[]) => Promise<User[]>;
  focusThread: FocusThread;
  marginOpen: boolean;
  onOpenMargin: () => void;
}) {
  const { workspaceId, onError, threadStore, resolveUsers } = props;
  const userName = props.user.name;
  const editor = useCreateBlockNote(
    withCollaboration({
      collaboration: {
        fragment: props.sync.fragment,
        // Shown to collaborators next to this user's cursor (Fase 3); amber like the caret.
        user: { name: userName, color: "#b97a1c" },
      },
      extensions: [CommentsExtension({ threadStore, resolveUsers })],
      // Files (pasted, dropped, or picked) are stored locally and referenced by a stable URL.
      uploadFile: async (file: File) => {
        try {
          return attachmentUrl((await saveAttachment(workspaceId, file)).id);
        } catch (err) {
          onError(`Could not add ${file.name}: ${errorMessage(err)}`);
          throw err;
        }
      },
      resolveFileUrl: (url: string) => resolveFileUrl(url),
    }),
    [props.sync, workspaceId, onError, threadStore, resolveUsers, userName],
  );
  props.editorRef.current = editor;

  // Bring a thread into view when asked (from the Inbox).
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const focusThread = props.focusThread;
  useEffect(() => {
    if (!focusThread) return;
    const { threadId } = focusThread;
    let thread: ReturnType<NoteThreadStore["getThread"]> | undefined;
    try {
      thread = threadStore.getThread(threadId);
    } catch {
      return;
    }
    if (isPageThreadData(thread)) {
      setSelectedThreadId(threadId);
      requestAnimationFrame(() =>
        document
          .querySelector(`[data-thread-id="${CSS.escape(threadId)}"]`)
          ?.scrollIntoView({ block: "center", behavior: "smooth" }),
      );
    } else {
      editor.getExtension(CommentsExtension)?.selectThread(threadId, true);
    }
  }, [focusThread, threadStore, editor]);

  return (
    <BlockNoteView
      editor={editor}
      editable={props.editable}
      theme={{ light: LIGHT_THEME, dark: LIGHT_THEME }}
      className="block-editor"
      slashMenu={false}
      comments={false}
    >
      {/* Our own margin cards replace the floating thread; the composer stays BlockNote's. */}
      <FloatingComposerController />
      <MarginThreads open={props.marginOpen} onOpen={props.onOpenMargin} />
      <PageComments
        store={threadStore}
        editable={props.editable}
        selectedThreadId={selectedThreadId}
        onError={onError}
      />
      <SuggestionMenuController triggerCharacter="/" suggestionMenuComponent={SlashMenu} />
    </BlockNoteView>
  );
}
