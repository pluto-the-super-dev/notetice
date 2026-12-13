import { getCurrentWindow } from "@tauri-apps/api/window";
import { Pin } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getProfile,
  getSettings,
  listNotes,
  listWorkspaces,
  type NoteMeta,
  onNotesChanged,
  setSetting,
  type Uuid,
} from "../lib/ipc";
import { NoteSync } from "../lib/noteSync";
import { appendToNote, quickNoteLines } from "../lib/quickNote";
import { PagePicker } from "./PagePicker";
import { QuickEditor } from "./QuickEditor";

const WORKSPACE_SETTING = "ui.workspace";
const TARGET_SETTING = "quick.target";
const PIN_SETTING = "quick.pin";
const STATUS_MS = 2500;

type Status = { text: string; error: boolean };

function errorText(err: unknown): string {
  return err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
}

/** The always-on-top window: pinned notes above, a box that adds text to a chosen page below. */
export function QuickWindow() {
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [pinned, setPinned] = useState<NoteMeta[]>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [userName, setUserName] = useState("");
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [sending, setSending] = useState(false);
  const pickerOpen = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);

  const showStatus = useCallback((s: Status) => {
    setStatus(s);
    window.setTimeout(() => setStatus((cur) => (cur === s ? null : cur)), STATUS_MS);
  }, []);
  const onError = useCallback((m: string) => showStatus({ text: m, error: true }), [showStatus]);

  const refresh = useCallback(async () => {
    try {
      const [workspaces, s, profile] = await Promise.all([
        listWorkspaces(),
        getSettings(),
        getProfile(),
      ]);
      const ws: Uuid | undefined =
        workspaces.find((w) => w.id === s[WORKSPACE_SETTING])?.id ?? workspaces[0]?.id;
      if (!ws) return;
      const [all, pins] = await Promise.all([
        listNotes(ws, { kind: "all" }),
        listNotes(ws, { kind: "pinned" }),
      ]);
      setSettings(s);
      setNotes(all);
      // Creation order keeps the tabs from reshuffling while a note is edited.
      setPinned([...pins].sort((a, b) => a.createdAt - b.createdAt));
      setUserName(profile.name ?? "");
    } catch (err) {
      onError(errorText(err));
    }
  }, [onError]);

  useEffect(() => {
    void refresh();
    const win = getCurrentWindow();
    // A non-activating panel (macOS) may not report native focus; the page still gets a DOM focus event.
    const onDomFocus = () => {
      void refresh();
      input.current?.focus();
    };
    window.addEventListener("focus", onDomFocus);
    const unlisten = [
      onNotesChanged(() => void refresh()),
      win.onFocusChanged(({ payload: focused }) => {
        if (!focused) return;
        void refresh();
        input.current?.focus();
      }),
    ];
    return () => {
      window.removeEventListener("focus", onDomFocus);
      for (const u of unlisten) void u.then((fn) => fn());
    };
  }, [refresh]);

  // Esc closes the page list first, then hides the window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || pickerOpen.current) return;
      void getCurrentWindow().hide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const target = useMemo(
    () => notes.find((n) => n.id === settings[TARGET_SETTING]) ?? notes[0] ?? null,
    [notes, settings],
  );
  const current = useMemo(
    () => pinned.find((n) => n.id === settings[PIN_SETTING]) ?? pinned[0] ?? null,
    [pinned, settings],
  );

  const remember = (key: string, value: string) => {
    setSettings((s) => ({ ...s, [key]: value }));
    setSetting(key, value).catch((err: unknown) => onError(errorText(err)));
  };

  const submit = async () => {
    if (!target || sending || quickNoteLines(text).join("") === "") return;
    setSending(true);
    try {
      await appendToNote(() => NoteSync.open(target.id), text);
      setText("");
      showStatus({ text: `Added to ${target.title || "Untitled"}`, error: false });
      if (settings[TARGET_SETTING] !== target.id) remember(TARGET_SETTING, target.id);
    } catch (err) {
      showStatus({ text: `Could not add the text: ${errorText(err)}`, error: true });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="quick">
      <div className="quick-tabs" data-tauri-drag-region role="tablist" aria-label="Pinned notes">
        {pinned.map((n) => (
          <button
            key={n.id}
            type="button"
            role="tab"
            className="quick-tab"
            aria-selected={n.id === current?.id}
            onClick={() => remember(PIN_SETTING, n.id)}
          >
            <span className={n.title ? undefined : "untitled"}>{n.title || "Untitled"}</span>
          </button>
        ))}
      </div>
      <main className="quick-sheet" role="tabpanel">
        {current ? (
          <QuickEditor note={current} userName={userName} onError={onError} />
        ) : (
          <p className="quick-empty">
            <Pin size={16} aria-hidden />
            Pin a note in the main window and it shows up here.
          </p>
        )}
      </main>
      <form
        className="quick-capture"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="quick-capture-head">
          <span className="quick-capture-label">Add to</span>
          <PagePicker
            notes={notes}
            target={target}
            onPick={(n) => {
              remember(TARGET_SETTING, n.id);
              input.current?.focus();
            }}
            onOpenChange={(open) => {
              pickerOpen.current = open;
              if (!open) input.current?.focus();
            }}
          />
          <span className="quick-status" role="status" data-error={status?.error || undefined}>
            {status?.text}
          </span>
        </div>
        <textarea
          ref={input}
          className="quick-input"
          rows={2}
          placeholder={target ? "Type a note" : "Create a page in the main window first"}
          aria-label="Quick note"
          disabled={!target}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <p className="quick-hint">
          <kbd>Enter</kbd> adds · <kbd>Shift</kbd>+<kbd>Enter</kbd> new line · <kbd>Esc</kbd> hides
        </p>
      </form>
    </div>
  );
}
