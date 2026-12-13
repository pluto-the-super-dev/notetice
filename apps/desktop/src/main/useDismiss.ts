import { type RefObject, useEffect } from "react";

/** Closes a popover on an outside click and restores focus to where it came from. */
export function useDismiss(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Element;
      // The Trash button toggles the panel itself.
      if (!ref.current?.contains(target) && !target.closest?.("[aria-haspopup='dialog']")) {
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      const lost = document.activeElement === document.body || document.activeElement === null;
      if (lost && returnTo?.isConnected) returnTo.focus();
    };
  }, [ref, onClose]);
}
