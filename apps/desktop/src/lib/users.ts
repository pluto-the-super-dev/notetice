// People as BlockNote's comment UI sees them, built from the workspace members. Avatars are
// drawn locally (initials on ink), never fetched.
import type { User } from "@blocknote/core";
import type { Member, Uuid } from "./ipc";

const UNKNOWN = "Someone";

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : [words[0] ?? "?"];
  return letters
    .map((w) => Array.from(w ?? "")[0] ?? "")
    .join("")
    .toUpperCase();
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** An SVG data URL: initials in paper cream on the brand's near-black ink. */
export function avatarUrl(name: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="16" fill="#1E1E1E"/><text x="16" y="16" dy="0.35em" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="13" font-weight="600" fill="#F3F1E5">${escapeXml(initials(name))}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function toUser(id: Uuid, name: string | undefined): User {
  const username = name?.trim() || UNKNOWN;
  return { id, username, avatarUrl: avatarUrl(username) };
}

/** Name of a user ID, "You" for the local user. */
export function displayName(id: Uuid | null, members: ReadonlyMap<Uuid, string>, me: Uuid): string {
  if (id === me) return "You";
  return (id && members.get(id)) || UNKNOWN;
}

/** A BlockNote resolver over a members map that may change (read through `current`). */
export function membersResolver(current: () => { members: Member[] }) {
  return async (ids: string[]): Promise<User[]> => {
    const byId = new Map(current().members.map((m) => [m.id, m.name]));
    return ids.map((id) => toUser(id, byId.get(id)));
  };
}

/** A comment body (BlockNote document) holding plain text, one paragraph per line. */
export function textToCommentBody(text: string): unknown[] {
  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line, i, all) => line !== "" || (i > 0 && i < all.length - 1))
    .map((line) => ({
      type: "paragraph",
      props: { textColor: "default", backgroundColor: "default", textAlignment: "left" },
      content: line ? [{ type: "text", text: line, styles: {} }] : [],
      children: [],
    }));
}
