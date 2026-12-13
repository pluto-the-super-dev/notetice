import { describe, expect, it } from "vitest";
import { acceleratorFromKey, displayShortcut } from "./shortcut";

const none = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };

describe("shortcut", () => {
  it("joins held modifiers with the key code", () => {
    expect(acceleratorFromKey({ ...none, altKey: true, shiftKey: true, code: "KeyN" })).toBe(
      "Alt+Shift+KeyN",
    );
    expect(acceleratorFromKey({ ...none, metaKey: true, ctrlKey: true, code: "Space" })).toBe(
      "Ctrl+Cmd+Space",
    );
  });

  it("waits for a real key and requires a modifier", () => {
    expect(acceleratorFromKey({ ...none, altKey: true, code: "AltLeft" })).toBeNull();
    expect(acceleratorFromKey({ ...none, code: "KeyN" })).toBeNull();
  });

  it("shows letters and digits without their code prefix", () => {
    expect(displayShortcut("Alt+Shift+KeyN")).toBe("Alt+Shift+N");
    expect(displayShortcut("Ctrl+Digit1")).toBe("Ctrl+1");
    expect(displayShortcut("Ctrl+Space")).toBe("Ctrl+Space");
  });
});
