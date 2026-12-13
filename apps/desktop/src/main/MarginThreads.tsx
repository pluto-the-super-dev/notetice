import { CommentsExtension } from "@blocknote/core/comments";
import {
  Thread,
  useBlockNoteEditor,
  useExtension,
  useExtensionState,
  useThreads,
} from "@blocknote/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { liveThreads } from "../lib/threadStore";

const GAP = 8;

/**
 * Comments on selected text, as cards in the right margin level with the text they are about
 * (like Notion), instead of BlockNote's popover. Cards that would overlap are pushed down. The
 * thread whose text is clicked opens for replies. Rendered inside BlockNoteView for its context.
 */
export function MarginThreads(props: { open: boolean; onOpen: () => void }) {
  const { open, onOpen } = props;
  const editor = useBlockNoteEditor();
  const comments = useExtension(CommentsExtension);
  const selectedId = useExtensionState(CommentsExtension, {
    editor,
    selector: (state) => state.selectedThreadId ?? null,
  });
  const threads = liveThreads(useThreads(), false).filter((t) => !t.resolved);
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;

  // Selecting a thread (clicking its text, or the Inbox) shows the column if it was hidden.
  useEffect(() => {
    if (selectedId && !open) onOpen();
  }, [selectedId, open, onOpen]);

  // A caret on a line that holds a comment highlights that comment; leaving the line clears it.
  useEffect(
    () =>
      editor.onSelectionChange(() => {
        // Read the cursor from the editor's state: on a mouse click the DOM selection has not
        // caught up yet when this fires, unlike with the arrow keys.
        const blockId = editor.getTextCursorPosition().block.id;
        const line = editor.domElement?.querySelector(
          `.bn-block[data-id="${CSS.escape(blockId)}"] .bn-block-content`,
        );
        const id = line?.querySelector("[data-bn-thread-id]")?.getAttribute("data-bn-thread-id");
        if ((id ?? null) !== selectedRef.current) comments.selectThread(id ?? undefined);
      }),
    [editor, comments],
  );
  const columnRef = useRef<HTMLDivElement>(null);
  const [tops, setTops] = useState<ReadonlyMap<string, number>>(new Map());

  const place = useCallback(() => {
    const column = columnRef.current;
    const root = column?.parentElement;
    if (!column || !root) return;
    const base = root.getBoundingClientRect().top;
    const wanted = threads
      .map((t) => {
        const mark = root.querySelector(`[data-bn-thread-id="${CSS.escape(t.id)}"]`);
        return { id: t.id, top: mark ? mark.getBoundingClientRect().top - base : null };
      })
      .filter((p): p is { id: string; top: number } => p.top !== null)
      .sort((a, b) => a.top - b.top);
    const next = new Map<string, number>();
    let floor = 0;
    for (const { id, top } of wanted) {
      const card = column.querySelector<HTMLElement>(`[data-margin-thread="${CSS.escape(id)}"]`);
      const y = Math.max(top, floor);
      next.set(id, y);
      floor = y + (card?.offsetHeight ?? 0) + GAP;
    }
    setTops((prev) =>
      prev.size === next.size && [...next].every(([k, v]) => prev.get(k) === v) ? prev : next,
    );
  }, [threads]);

  // Re-place after every render of the cards (their heights change when a thread opens) and
  // whenever the text moves: edits, window resizes, or the editor reflowing.
  useLayoutEffect(() => {
    place();
    const root = columnRef.current?.parentElement;
    const off = editor.onChange(place);
    const observer = new ResizeObserver(place);
    if (root) observer.observe(root);
    for (const card of columnRef.current?.children ?? []) observer.observe(card);
    return () => {
      off?.();
      observer.disconnect();
    };
  }, [editor, place]);

  if (threads.length === 0 || !open) return null;
  return (
    <div className="margin-threads" ref={columnRef}>
      {threads.map((thread) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: the Thread inside is the keyboard path
        // biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut; same reason
        <div
          key={thread.id}
          className="margin-thread"
          data-margin-thread={thread.id}
          data-selected={thread.id === selectedId ? "" : undefined}
          style={{
            top: tops.get(thread.id) ?? 0,
            visibility: tops.has(thread.id) ? "visible" : "hidden",
          }}
          onClick={() => {
            if (thread.id !== selectedId) comments.selectThread(thread.id);
          }}
        >
          <Thread thread={thread} selected={thread.id === selectedId} />
        </div>
      ))}
    </div>
  );
}
