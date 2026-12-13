import { describe, expect, it } from "vitest";
import { avatarUrl, displayName, initials, membersResolver, textToCommentBody } from "./users";

describe("users", () => {
  it("makes initials", () => {
    expect(initials("Ari")).toBe("A");
    expect(initials("ari van satria")).toBe("AS");
    expect(initials("  ")).toBe("?");
    expect(initials("éva")).toBe("É");
  });

  it("draws avatars locally and escapes names", () => {
    const url = avatarUrl("<b>");
    expect(url.startsWith("data:image/svg+xml,")).toBe(true);
    expect(decodeURIComponent(url)).not.toContain("<b>");
  });

  it("resolves members and unknown people", async () => {
    const resolve = membersResolver(() => ({ members: [{ id: "a", name: "Ari", isOwner: true }] }));
    const users = await resolve(["a", "x"]);
    expect(users.map((u) => u.username)).toEqual(["Ari", "Someone"]);
    const members = new Map([["a", "Ari"]]);
    expect(displayName("a", members, "me")).toBe("Ari");
    expect(displayName("me", members, "me")).toBe("You");
    expect(displayName(null, members, "me")).toBe("Someone");
  });

  it("turns text into a comment body", () => {
    const body = textToCommentBody("Hello\n\nworld\n") as { content: { text: string }[] }[];
    expect(body.map((b) => b.content.map((c) => c.text).join(""))).toEqual(["Hello", "", "world"]);
    expect(textToCommentBody("   ")).toEqual([]);
  });
});
