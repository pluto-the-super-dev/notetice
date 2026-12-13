// Turns a key press into the accelerator text the Rust side parses (global-hotkey syntax,
// e.g. "Alt+Shift+KeyN"), and back into something readable.

const MODIFIER_CODES = /^(Control|Alt|Shift|Meta)(Left|Right)$/;

export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** `null` while only modifiers are held, or when no modifier is held (a bare key is not a valid shortcut). */
export function acceleratorFromKey(e: KeyPress): string | null {
  if (MODIFIER_CODES.test(e.code)) return null;
  const mods = [
    e.ctrlKey && "Ctrl",
    e.altKey && "Alt",
    e.shiftKey && "Shift",
    e.metaKey && "Cmd",
  ].filter(Boolean);
  return mods.length > 0 ? [...mods, e.code].join("+") : null;
}

/** "Alt+Shift+KeyN" -> "Alt+Shift+N". */
export function displayShortcut(accelerator: string): string {
  return accelerator.replace(/\b(?:Key|Digit)(\w)\b/g, "$1");
}
