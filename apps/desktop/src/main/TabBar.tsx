import { Plus, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import { displayTitle } from "../lib/format";
import type { NoteMeta, Uuid } from "../lib/ipc";
import type { SaveState } from "../lib/noteSync";
import type { Tab } from "../lib/tabs";
import { MOD } from "./noteActions";
import { RegMark, SAVE_LABEL } from "./RegMark";

interface TabBarProps {
  tabs: Tab[];
  activeId: string;
  noteById: (id: Uuid) => NoteMeta | undefined;
  saveStateOf: (id: Uuid) => SaveState;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
}

/** The open notes, as tabs along the top of the editor. The strip's empty space drags the
 * window (macOS overlay title bar). */
export function TabBar(props: TabBarProps) {
  const { tabs, activeId } = props;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") {
      return;
    }
    e.preventDefault();
    const list = e.currentTarget;
    const i = tabs.findIndex((t) => t.id === activeId);
    const next =
      e.key === "Home"
        ? tabs[0]
        : e.key === "End"
          ? tabs[tabs.length - 1]
          : tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    if (!next) return;
    props.onActivate(next.id);
    requestAnimationFrame(() =>
      list.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus(),
    );
  };

  return (
    <div className="tab-strip" data-tauri-drag-region>
      <div className="tabs" role="tablist" aria-label="Open notes" onKeyDown={onKeyDown}>
        {tabs.map((tab) => {
          const note = tab.noteId ? props.noteById(tab.noteId) : undefined;
          const title = note ? displayTitle(note.title) : "New tab";
          const active = tab.id === activeId;
          // Like an editor's unsaved dot: the mark only shows while a note is not on disk.
          const saveState = tab.noteId ? props.saveStateOf(tab.noteId) : "saved";
          return (
            <div
              key={tab.id}
              className="tab"
              data-active={active ? "" : undefined}
              data-trashed={note?.deletedAt != null ? "" : undefined}
            >
              <button
                type="button"
                role="tab"
                className="tab-button"
                data-tab={tab.id}
                aria-selected={active}
                aria-controls="editor-panel"
                tabIndex={active ? 0 : -1}
                title={saveState === "saved" ? title : `${title} — ${SAVE_LABEL[saveState]}`}
                onClick={() => props.onActivate(tab.id)}
                onAuxClick={(e) => {
                  if (e.button === 1) props.onClose(tab.id);
                }}
              >
                {saveState !== "saved" && <RegMark state={saveState} size={14} announce={false} />}
                <span className={note?.title.trim() ? "tab-title" : "tab-title untitled"}>
                  {title}
                </span>
                {saveState !== "saved" && (
                  <span className="visually-hidden">, {SAVE_LABEL[saveState]}</span>
                )}
              </button>
              <button
                type="button"
                className="tab-close"
                tabIndex={-1}
                aria-label={`Close ${title}`}
                title={`Close tab (${MOD}W)`}
                onClick={() => props.onClose(tab.id)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="icon-button tab-new"
        aria-label="New tab"
        title={`New tab (${MOD}T)`}
        onClick={props.onNew}
      >
        <Plus size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
