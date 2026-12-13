import { Thread, useThreads } from "@blocknote/react";
import { MessageSquare } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useState } from "react";
import { liveThreads, type NoteThreadStore, PAGE_THREAD } from "../lib/threadStore";
import { textToCommentBody } from "../lib/users";
import { MOD } from "./noteActions";

interface PageCommentsProps {
  store: NoteThreadStore;
  editable: boolean;
  /** Thread to highlight (opened from the Inbox). */
  selectedThreadId: string | null;
  onError: (message: string) => void;
}

/**
 * Comments about the whole note, under its title (like Notion). Rendered inside BlockNoteView
 * so BlockNote's Thread component (replies, edit, resolve) has its editor context.
 */
export function PageComments(props: PageCommentsProps) {
  const threads = liveThreads(useThreads(), true).filter((t) => !t.resolved);
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const body = textToCommentBody(draft);
    if (body.length === 0 || saving) return;
    setSaving(true);
    try {
      await props.store.createThread({ initialComment: { body }, metadata: PAGE_THREAD });
      setDraft("");
      setOpen(false);
    } catch (err) {
      props.onError(`Could not add the comment: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDraft("");
      setOpen(false);
    }
    // Keep typing here from reaching the note's keyboard shortcuts.
    e.stopPropagation();
  };

  if (threads.length === 0 && !props.editable) return null;

  return (
    <section className="page-comments" aria-label="Comments on this note" id="page-comments">
      {threads.map((thread) => (
        <div
          key={thread.id}
          className="page-thread"
          data-thread-id={thread.id}
          data-selected={thread.id === props.selectedThreadId ? "" : undefined}
        >
          <Thread thread={thread} selected={thread.id === props.selectedThreadId} />
        </div>
      ))}
      {props.editable &&
        (open ? (
          <form className="page-composer" onSubmit={(e) => void submit(e)}>
            <label className="visually-hidden" htmlFor="page-comment-input">
              Comment on this note
            </label>
            <textarea
              id="page-comment-input"
              className="page-composer-input"
              // biome-ignore lint/a11y/noAutofocus: opened on request
              autoFocus
              rows={2}
              value={draft}
              placeholder="Add a comment…"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
            />
            <div className="page-composer-actions">
              <span className="page-composer-hint">{MOD}Enter to post · Esc to cancel</span>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setDraft("");
                  setOpen(false);
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="button button-primary"
                disabled={saving || draft.trim() === ""}
              >
                Comment
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="page-comment-add"
            data-page-comment-add=""
            onClick={() => setOpen(true)}
          >
            <MessageSquare size={14} aria-hidden="true" />
            Add a comment
          </button>
        ))}
    </section>
  );
}
