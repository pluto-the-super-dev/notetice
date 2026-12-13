import { useEffect, useRef, useState } from "react";
import { getSettings, setSetting } from "../lib/ipc";
import { acceleratorFromKey, displayShortcut } from "../lib/shortcut";
import { useDismiss } from "./useDismiss";

const SHORTCUT_SETTING = "quick.shortcut";
const HIDE_ON_BLUR_SETTING = "quick.hide_on_blur";
/** Must match DEFAULT_SHORTCUT in src-tauri/src/quick.rs. */
const DEFAULT_SHORTCUT = "Alt+Shift+KeyN";

function errorText(err: unknown): string {
  return err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
}

/** App settings, above the Settings button. Each change is saved as soon as it is made. */
export function SettingsPanel(props: { anchor: DOMRect; onClose: () => void }) {
  const { onClose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [shortcut, setShortcut] = useState(DEFAULT_SHORTCUT);
  const [hideOnBlur, setHideOnBlur] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDismiss(ref, onClose);

  useEffect(() => {
    let alive = true;
    getSettings()
      .then((s) => {
        if (!alive) return;
        setShortcut(s[SHORTCUT_SETTING] ?? DEFAULT_SHORTCUT);
        setHideOnBlur(s[HIDE_ON_BLUR_SETTING] === "true");
      })
      .catch((err: unknown) => alive && setError(errorText(err)));
    return () => {
      alive = false;
    };
  }, []);

  const saveShortcut = (accelerator: string) => {
    setRecording(false);
    setSetting(SHORTCUT_SETTING, accelerator).then(
      () => {
        setShortcut(accelerator);
        setError(null);
      },
      // The previous shortcut stays active, so the button keeps showing it.
      (err: unknown) => setError(errorText(err)),
    );
  };

  return (
    <div
      ref={ref}
      className="trash-panel"
      style={{ left: props.anchor.left, bottom: window.innerHeight - props.anchor.top + 8 }}
      role="dialog"
      aria-label="Settings"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !recording) {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="trash-panel-head">
        <h2 className="trash-panel-title">Quick window</h2>
        <span className="trash-panel-note">
          Pinned notes and a box that adds text to a page, from any app.
        </span>
      </div>
      <div className="settings-row">
        <span id="shortcut-label">Shortcut</span>
        <button
          type="button"
          className="button shortcut-button"
          aria-labelledby="shortcut-label shortcut-value"
          data-recording={recording || undefined}
          onClick={() => {
            setError(null);
            setRecording((r) => !r);
          }}
          onBlur={() => setRecording(false)}
          onKeyDown={(e) => {
            if (!recording) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Escape") return setRecording(false);
            const accelerator = acceleratorFromKey(e);
            if (accelerator) saveShortcut(accelerator);
          }}
        >
          <span id="shortcut-value">
            {recording ? "Press the new shortcut" : displayShortcut(shortcut)}
          </span>
        </button>
      </div>
      <p className="settings-error" role="alert">
        {error}
      </p>
      <label className="settings-row">
        <span>Hide when it loses focus</span>
        <input
          type="checkbox"
          checked={hideOnBlur}
          onChange={(e) => {
            const next = e.target.checked;
            setHideOnBlur(next);
            setSetting(HIDE_ON_BLUR_SETTING, String(next)).catch((err: unknown) => {
              setHideOnBlur(!next);
              setError(errorText(err));
            });
          }}
        />
      </label>
    </div>
  );
}
