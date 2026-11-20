// Generates a note document with comment threads written by BlockNote's own YjsThreadStore, so
// the Rust comment reader in notetice-core is checked against BlockNote's real layout.
// Run from apps/desktop: `node scripts/make-comments-fixture.mjs`.
import { writeFileSync } from "node:fs";
import { DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import * as Y from "yjs";

// Fixed IDs so the Rust test can name them.
const ALICE = "01a1f9b0-0000-7000-8000-00000000000a";
const BOB = "01a1f9b0-0000-7000-8000-00000000000b";

const body = (text) => [
  {
    id: "b",
    type: "paragraph",
    props: { textColor: "default", backgroundColor: "default", textAlignment: "left" },
    content: [{ type: "text", text, styles: {} }],
    children: [],
  },
];

const doc = new Y.Doc();
const threads = doc.getMap("threads");
const alice = new YjsThreadStore(ALICE, threads, new DefaultThreadStoreAuth(ALICE, "editor"));
const bob = new YjsThreadStore(BOB, threads, new DefaultThreadStoreAuth(BOB, "editor"));

// An inline thread started by Alice, answered by Bob, then by Alice again.
const inline = await alice.createThread({
  initialComment: { body: body("Is this the final list?") },
});
await bob.addComment({ threadId: inline.id, comment: { body: body("Almost, add oat milk") } });
await alice.addComment({ threadId: inline.id, comment: { body: body("Done") } });

// A page-level thread started by Bob, with one soft-deleted comment.
const page = await bob.createThread({
  initialComment: { body: body("Nice note overall") },
  metadata: { kind: "page" },
});
const oops = await bob.addComment({ threadId: page.id, comment: { body: body("typo comment") } });
await bob.deleteComment({ threadId: page.id, commentId: oops.id, softDelete: true });

// A resolved thread started by Alice.
const done = await alice.createThread({ initialComment: { body: body("Fixed the heading") } });
await alice.resolveThread({ threadId: done.id });

const out = new URL(
  "../../../crates/notetice-core/tests/fixtures/blocknote-comments.bin",
  import.meta.url,
);
writeFileSync(out, Y.encodeStateAsUpdate(doc));
console.log(`wrote ${out.pathname}`);
console.log(JSON.stringify({ inline: inline.id, page: page.id, resolved: done.id }));
