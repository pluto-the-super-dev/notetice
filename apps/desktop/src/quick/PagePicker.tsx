import { ChevronDown, FileText } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { NoteMeta } from "../lib/ipc";

const MAX_SHOWN = 50;

/** Chooses the page quick notes are added to: a button that opens a searchable list. */
export function PagePicker(props: {
  notes: NoteMeta[];
  target: NoteMeta | null;
  onPick: (note: NoteMeta) => void;
  /** Reports open/closed so Esc can close the list before it hides the window. */
  onOpenChange: (open: boolean) => void;
}) {
  const { onOpenChange } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return props.notes
      .filter((n) => !q || (n.title || "Untitled").toLowerCase().includes(q))
      .slice(0, MAX_SHOWN);
  }, [props.notes, query]);

  useEffect(() => onOpenChange(open), [open, onOpenChange]);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const pick = (note: NoteMeta) => {
    props.onPick(note);
    close();
  };

  return (
    <div className="page-picker">
      <button
        type="button"
        className="page-picker-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
      >
        <FileText size={14} className="page-picker-icon" aria-hidden />
        <span className="page-picker-title">
          {props.target ? props.target.title || "Untitled" : "Choose a page"}
        </span>
        <ChevronDown size={14} className="page-picker-icon" aria-hidden />
      </button>
      {open && (
        <div className="page-picker-popover">
          <input
            ref={input}
            className="page-picker-search"
            placeholder="Find a page"
            aria-label="Find a page"
            aria-controls={listId}
            aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, shown.length - 1));
              else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
              else if (e.key === "Enter" && shown[active]) pick(shown[active]);
              else if (e.key === "Escape") close();
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
          />
          <div id={listId} className="page-picker-list" role="listbox" aria-label="Pages">
            {shown.map((n, i) => (
              <button
                type="button"
                key={n.id}
                id={`${listId}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={n.id === props.target?.id}
                data-active={i === active}
                className={n.title ? undefined : "untitled"}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => pick(n)}
              >
                {n.title || "Untitled"}
              </button>
            ))}
            {shown.length === 0 && <p className="page-picker-empty">No page matches.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
