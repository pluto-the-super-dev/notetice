import type { KeyboardEvent } from "react";
import { displayTitle, formatNoteDate } from "../lib/format";
import type { InboxItem, Uuid } from "../lib/ipc";
import { avatarUrl, displayName } from "../lib/users";

interface InboxListProps {
  items: InboxItem[];
  members: ReadonlyMap<Uuid, string>;
  me: Uuid;
  onOpen: (item: InboxItem, inNewTab: boolean) => void;
}

function action(item: InboxItem): string {
  if (!item.startsThread) return "replied on";
  return item.kind === "page" ? "commented on" : "commented in";
}

/** Comments from other people: who, on which note, what they said, and when. Unread items are
 * set in a heavier weight (weight, not colour, carries the state). */
export function InboxList(props: InboxListProps) {
  if (props.items.length === 0) {
    return <p className="section-empty">Comments from people you share notes with show up here.</p>;
  }

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(".inbox-row"));
    const next =
      rows[rows.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <ul className="inbox-list" onKeyDown={onKeyDown}>
      {props.items.map((item) => {
        const author = displayName(item.authorId, props.members, props.me);
        const title = displayTitle(item.noteTitle);
        return (
          <li key={`${item.noteId}:${item.commentId}`}>
            <button
              type="button"
              className="inbox-row"
              data-unread={item.read ? undefined : ""}
              onClick={(e) => props.onOpen(item, e.metaKey || e.ctrlKey)}
              onAuxClick={(e) => {
                if (e.button === 1) props.onOpen(item, true);
              }}
            >
              <img className="inbox-avatar" src={avatarUrl(author)} alt="" />
              <span className="inbox-text">
                <span className="inbox-line">
                  <span className="inbox-author">{author}</span> {action(item)}{" "}
                  <span className="inbox-note">{title}</span>
                </span>
                {item.excerpt && <span className="inbox-excerpt">{item.excerpt}</span>}
                <time className="inbox-time" dateTime={new Date(item.createdAt).toISOString()}>
                  {formatNoteDate(item.createdAt)}
                </time>
              </span>
              {!item.read && <span className="visually-hidden">, unread</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
