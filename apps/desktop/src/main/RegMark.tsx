import type { SaveState } from "../lib/noteSync";

export const SAVE_LABEL: Record<SaveState, string> = {
  saved: "Saved",
  pending: "Saving…",
  error: "Not saved — retrying",
};

interface RegMarkProps {
  state: SaveState;
  /** Pixel size; the compact copies (toolbar, tabs) are smaller and drawn with a heavier line. */
  size?: number;
  /** Only one mark per note announces changes to screen readers. */
  announce?: boolean;
}

/**
 * A printer's registration mark that shows whether the note is on disk: dashed while edits are
 * waiting, inked solid once written, struck through when writing failed.
 */
export function RegMark({ state, size = 20, announce = true }: RegMarkProps) {
  return (
    <span
      className="regmark"
      data-state={state}
      data-compact={size < 20 ? "" : undefined}
      title={SAVE_LABEL[state]}
    >
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
        <circle className="regmark-ring" cx="12" cy="12" r="6.5" pathLength="100" />
        <path className="regmark-cross" d="M12 1.5v21M1.5 12h21" />
        <circle className="regmark-dot" cx="12" cy="12" r="2.25" />
        <path className="regmark-strike" d="M4 20 20 4" />
      </svg>
      {announce && (
        <span className="visually-hidden" role="status" aria-live="polite">
          {SAVE_LABEL[state]}
        </span>
      )}
    </span>
  );
}
