import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  /** Shown right-aligned, e.g. "⌘X". */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export type MenuEntry = MenuItem | "separator";

interface ContextMenuProps {
  /** Viewport point the menu opens from (cursor, or the corner of the button). */
  x: number;
  y: number;
  label: string;
  items: MenuEntry[];
  onClose: () => void;
}

const MARGIN = 8;

/** A small action menu on raised stock. Arrow keys move, Enter selects, Escape or a click
 * outside closes, and focus returns to where it was. */
export function ContextMenu(props: ContextMenuProps) {
  const { onClose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: props.x, top: props.y });

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    setPos({
      left: Math.max(MARGIN, Math.min(props.x, window.innerWidth - width - MARGIN)),
      top: Math.max(MARGIN, Math.min(props.y, window.innerHeight - height - MARGIN)),
    });
  }, [props.x, props.y]);

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onBlur = () => onClose();
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("blur", onBlur);
      // Only when focus would otherwise be lost: an action may have focused something else.
      const lost = document.activeElement === document.body || document.activeElement === null;
      if (lost && returnTo?.isConnected) returnTo.focus();
    };
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const buttons = Array.from(
      ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
    );
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      buttons[(i + step + buttons.length) % buttons.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      buttons[e.key === "Home" ? 0 : buttons.length - 1]?.focus();
    }
  };

  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      aria-label={props.label}
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {props.items.map((item, i) =>
        item === "separator" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: separators are positional
          <hr key={`sep-${i}`} className="menu-separator" />
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={item.danger ? "menu-item danger" : "menu-item"}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {item.icon}
            <span className="menu-label">{item.label}</span>
            {item.hint && <kbd className="menu-hint">{item.hint}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}
