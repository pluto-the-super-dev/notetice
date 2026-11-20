import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { uuidv7 } from "./ids";
import {
  isPageThread,
  liveThreads,
  NoteThreadStore,
  PAGE_THREAD,
  THREADS_MAP,
} from "./threadStore";

const ME = "01a1f9b0-0000-7000-8000-00000000000a";
const BOB = "01a1f9b0-0000-7000-8000-00000000000b";
const body = (text: string) => [{ type: "paragraph", content: text }];
const V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function stores() {
  const doc = new Y.Doc();
  const threads = doc.getMap(THREADS_MAP);
  return {
    doc,
    threads,
    me: new NoteThreadStore(ME, threads),
    bob: new NoteThreadStore(BOB, threads),
  };
}

describe("uuidv7", () => {
  it("is a v7 UUID ordered by time", () => {
    const a = uuidv7(1_000);
    const b = uuidv7(2_000);
    expect(a).toMatch(V7);
    expect(a < b).toBe(true);
    expect(a.slice(0, 13)).toBe("00000000-03e8");
  });
});

describe("NoteThreadStore", () => {
  it("creates threads and replies with v7 IDs in BlockNote's layout", async () => {
    const { threads, me, bob } = stores();
    const thread = await me.createThread({ initialComment: { body: body("Hi") } });
    expect(thread.id).toMatch(V7);
    const reply = await bob.addComment({ threadId: thread.id, comment: { body: body("Yo") } });
    expect(reply.id).toMatch(V7);
    expect(reply.userId).toBe(BOB);

    const stored = threads.get(thread.id) as Y.Map<unknown>;
    const comments = stored.get("comments") as Y.Array<Y.Map<unknown>>;
    expect(comments.length).toBe(2);
    expect(typeof comments.get(0).get("createdAt")).toBe("number");
    expect(comments.get(0).get("reactionsByUser")).toBeInstanceOf(Y.Map);
    expect(me.getThread(thread.id).comments.map((c) => c.userId)).toEqual([ME, BOB]);
  });

  it("marks page threads", async () => {
    const { me } = stores();
    const page = await me.createThread({
      initialComment: { body: body("p") },
      metadata: PAGE_THREAD,
    });
    const inline = await me.createThread({ initialComment: { body: body("i") } });
    expect(isPageThread(me.getThread(page.id))).toBe(true);
    expect(isPageThread(me.getThread(inline.id))).toBe(false);
    expect(liveThreads(me.getThreads(), true).map((t) => t.id)).toEqual([page.id]);
    expect(liveThreads(me.getThreads(), false).map((t) => t.id)).toEqual([inline.id]);
  });

  it("only ever soft-deletes", async () => {
    const { threads, me, bob } = stores();
    const thread = await me.createThread({ initialComment: { body: body("a") } });
    const reply = await bob.addComment({ threadId: thread.id, comment: { body: body("b") } });

    // Only the author may delete a comment.
    await expect(me.deleteComment({ threadId: thread.id, commentId: reply.id })).rejects.toThrow();
    await bob.deleteComment({ threadId: thread.id, commentId: reply.id });
    let data = me.getThread(thread.id);
    expect(data.comments).toHaveLength(2);
    expect(data.comments[1]?.deletedAt).toBeInstanceOf(Date);
    expect(data.comments[1]?.body).toBeUndefined();

    // Deleting the thread keeps it in the map, hidden.
    await expect(bob.deleteThread({ threadId: thread.id })).rejects.toThrow();
    await me.deleteThread({ threadId: thread.id });
    expect(threads.has(thread.id)).toBe(true);
    data = me.getThread(thread.id);
    expect(data.resolved).toBe(true);
    expect(data.comments.every((c) => c.deletedAt)).toBe(true);
    expect((threads.get(thread.id) as Y.Map<unknown>).get("deletedAt")).toBeTypeOf("number");
    expect(liveThreads(me.getThreads(), false)).toEqual([]);
    await expect(me.unresolveThread({ threadId: thread.id })).rejects.toThrow();
  });

  it("deleting the last live comment hides the thread", async () => {
    const { me } = stores();
    const thread = await me.createThread({ initialComment: { body: body("only") } });
    await me.deleteComment({ threadId: thread.id, commentId: thread.comments[0]?.id ?? "" });
    expect(me.getThread(thread.id).resolved).toBe(true);
  });

  it("refuses reactions and edits to others' comments", async () => {
    const { me, bob } = stores();
    const thread = await me.createThread({ initialComment: { body: body("a") } });
    const commentId = thread.comments[0]?.id ?? "";
    await expect(me.addReaction({ threadId: thread.id, commentId, emoji: "👍" })).rejects.toThrow();
    await expect(
      bob.updateComment({ threadId: thread.id, commentId, comment: { body: body("x") } }),
    ).rejects.toThrow();
    await me.updateComment({ threadId: thread.id, commentId, comment: { body: body("edited") } });
    expect(me.getThread(thread.id).comments[0]?.body).toEqual(body("edited"));
  });

  it("resolves and reopens", async () => {
    const { me, bob } = stores();
    const thread = await me.createThread({ initialComment: { body: body("a") } });
    await bob.resolveThread({ threadId: thread.id });
    expect(me.getThread(thread.id).resolvedBy).toBe(BOB);
    await me.unresolveThread({ threadId: thread.id });
    expect(me.getThread(thread.id).resolved).toBe(false);
  });
});
