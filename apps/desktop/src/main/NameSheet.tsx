import { type FormEvent, useState } from "react";
import { LogoMark } from "./LogoMark";

interface NameSheetProps {
  /** Pre-filled when renaming; empty on first launch. */
  initial: string;
  /** First launch has no way out; renaming can be cancelled. */
  onCancel?: () => void;
  onSave: (name: string) => Promise<void>;
  /** Overrides for asking something other than the user's own name. */
  text?: { title: string; help: string; label: string; save: string };
}

/**
 * Asks who is writing. Shown once on first launch (before the app), and again when the user
 * renames themselves. The name is what collaborators see next to notes and comments.
 */
export function NameSheet(props: NameSheetProps) {
  const [name, setName] = useState(props.initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed || saving) return;
    setSaving(true);
    setError(null);
    try {
      await props.onSave(trimmed);
    } catch (err) {
      setError(
        err && typeof err === "object" && "message" in err ? String(err.message) : String(err),
      );
      setSaving(false);
    }
  };

  return (
    <div className="name-sheet" data-tauri-drag-region>
      <form className="name-card" onSubmit={(e) => void submit(e)} aria-labelledby="name-title">
        <span className="name-mark" aria-hidden="true">
          <LogoMark size={28} />
        </span>
        <h1 id="name-title" className="name-title">
          {props.text?.title ?? (props.onCancel ? "Change your name" : "What should we call you?")}
        </h1>
        <p className="name-help" id="name-help">
          {props.text?.help ??
            "Your name appears on your notes and comments when you share a workspace. It stays on this device until you sync."}
        </p>
        <label className="visually-hidden" htmlFor="name-input">
          {props.text?.label ?? "Your name"}
        </label>
        <input
          id="name-input"
          className="name-input"
          // biome-ignore lint/a11y/noAutofocus: this field is the only thing on the screen
          autoFocus
          value={name}
          maxLength={80}
          autoComplete={props.text ? "off" : "name"}
          placeholder={props.text?.label ?? "Your name"}
          aria-describedby={error ? "name-help name-error" : "name-help"}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && props.onCancel) props.onCancel();
          }}
        />
        {error && (
          <p className="name-error" id="name-error" role="alert">
            {error}
          </p>
        )}
        <div className="name-actions">
          {props.onCancel && (
            <button type="button" className="button" onClick={props.onCancel}>
              Cancel
            </button>
          )}
          <button type="submit" className="button button-primary" disabled={!trimmed || saving}>
            {saving ? "Saving…" : (props.text?.save ?? (props.onCancel ? "Save" : "Continue"))}
          </button>
        </div>
      </form>
    </div>
  );
}
