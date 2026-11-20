// Comment threads stored in a note's own Y.Doc, in the `threads` map (read by Rust, see
// crates/notetice-core/src/comments.rs). Reads come from BlockNote's YjsThreadStoreBase, so its
// comment UI works unchanged; writes follow BlockNote's YjsThreadStore layout with two
// differences required by note-tice!'s data rules:
// - IDs are UUIDv7 (BlockNote uses v4);
// - nothing is ever removed from the document: deleting a comment or a thread is a soft delete
//   (`deletedAt`), and reactions are disabled because removing one deletes a map entry.
import type { CommentBody, CommentData, ThreadData } from "@blocknote/core/comments";
import { DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStoreBase } from "@blocknote/core/yjs";
import * as Y from "yjs";
import { uuidv7 } from "./ids";

/** Name of the map holding a note's threads; must match THREADS_MAP in notetice-core. */
export const THREADS_MAP = "threads";

/** Metadata of a thread about the whole note rather than a text selection. */
export const PAGE_THREAD = { kind: "page" } as const;

export function isPageThread(thread: ThreadData): boolean {
  const meta: unknown = thread.metadata;
  return typeof meta === "object" && meta !== null && (meta as { kind?: unknown }).kind === "page";
}

/** Everyone may comment and resolve any thread; only authors edit or delete their own comments,
 * only a thread's author deletes the thread, and nobody can react (see above). */
export class NoteThreadAuth extends DefaultThreadStoreAuth {
  constructor(private readonly me: string) {
    super(me, "editor");
  }

  override canDeleteComment(comment: CommentData): boolean {
    return comment.userId === this.me;
  }

  override canDeleteThread(thread: ThreadData): boolean {
    return thread.comments[0]?.userId === this.me;
  }

  override canAddReaction(): boolean {
    return false;
  }

  override canDeleteReaction(): boolean {
    return false;
  }
}

function commentToYMap(comment: {
  id: string;
  userId: string;
  at: number;
  body: CommentBody;
  metadata: unknown;
}): Y.Map<unknown> {
  const map = new Y.Map<unknown>();
  map.set("id", comment.id);
  map.set("userId", comment.userId);
  map.set("createdAt", comment.at);
  map.set("updatedAt", comment.at);
  map.set("body", comment.body);
  map.set("reactionsByUser", new Y.Map());
  map.set("metadata", comment.metadata);
  return map;
}

type ThreadMap = Y.Map<unknown>;
type CommentList = Y.Array<Y.Map<unknown>>;

export class NoteThreadStore extends YjsThreadStoreBase {
  constructor(
    private readonly userId: string,
    threads: Y.Map<unknown>,
  ) {
    super(threads, new NoteThreadAuth(userId));
  }

  private transact<T, R>(fn: (options: T) => R): (options: T) => Promise<R> {
    return async (options: T) => {
      const doc = this.threadsYMap.doc;
      if (!doc) throw new Error("The threads map is not attached to a document");
      let result: R | undefined;
      doc.transact(() => {
        result = fn(options);
      });
      return result as R;
    };
  }

  private thread(threadId: string): ThreadMap {
    const thread = this.threadsYMap.get(threadId);
    if (!(thread instanceof Y.Map)) throw new Error("Thread not found");
    return thread;
  }

  private comment(thread: ThreadMap, commentId: string): Y.Map<unknown> {
    const list = thread.get("comments") as CommentList;
    for (const c of list) if (c.get("id") === commentId) return c;
    throw new Error("Comment not found");
  }

  private data(threadId: string, commentId: string): CommentData {
    const found = this.getThread(threadId).comments.find((c) => c.id === commentId);
    if (!found) throw new Error("Comment not found");
    return found;
  }

  addThreadToDocument = undefined;

  createThread = this.transact(
    (options: {
      initialComment: { body: CommentBody; metadata?: unknown };
      metadata?: unknown;
    }) => {
      if (!this.auth.canCreateThread()) throw new Error("Not authorized");
      const at = Date.now();
      const id = uuidv7(at);
      const thread = new Y.Map<unknown>();
      thread.set("id", id);
      thread.set("createdAt", at);
      thread.set("updatedAt", at);
      const comments = new Y.Array<Y.Map<unknown>>();
      comments.push([
        commentToYMap({
          id: uuidv7(at),
          userId: this.userId,
          at,
          body: options.initialComment.body,
          metadata: options.initialComment.metadata,
        }),
      ]);
      thread.set("comments", comments);
      thread.set("resolved", false);
      thread.set("metadata", options.metadata);
      this.threadsYMap.set(id, thread);
      return this.getThread(id);
    },
  );

  addComment = this.transact(
    (options: { comment: { body: CommentBody; metadata?: unknown }; threadId: string }) => {
      const thread = this.thread(options.threadId);
      if (!this.auth.canAddComment(this.getThread(options.threadId))) {
        throw new Error("Not authorized");
      }
      const at = Date.now();
      const id = uuidv7(at);
      (thread.get("comments") as CommentList).push([
        commentToYMap({
          id,
          userId: this.userId,
          at,
          body: options.comment.body,
          metadata: options.comment.metadata,
        }),
      ]);
      thread.set("updatedAt", at);
      const added = this.getThread(options.threadId).comments.find((c) => c.id === id);
      if (!added) throw new Error("Comment not found");
      return added;
    },
  );

  updateComment = this.transact(
    (options: {
      comment: { body: CommentBody; metadata?: unknown };
      threadId: string;
      commentId: string;
    }) => {
      const comment = this.comment(this.thread(options.threadId), options.commentId);
      if (!this.auth.canUpdateComment(this.data(options.threadId, options.commentId))) {
        throw new Error("Not authorized");
      }
      if (comment.get("deletedAt")) throw new Error("Comment was deleted");
      comment.set("body", options.comment.body);
      comment.set("updatedAt", Date.now());
      comment.set("metadata", options.comment.metadata);
    },
  );

  /** Always a soft delete; when the last live comment goes, the thread is marked deleted and
   * resolved, which hides it in the editor. */
  deleteComment = this.transact((options: { threadId: string; commentId: string }) => {
    const thread = this.thread(options.threadId);
    const comment = this.comment(thread, options.commentId);
    if (!this.auth.canDeleteComment(this.data(options.threadId, options.commentId))) {
      throw new Error("Not authorized");
    }
    if (comment.get("deletedAt")) throw new Error("Comment already deleted");
    const at = Date.now();
    comment.set("deletedAt", at);
    comment.set("body", undefined);
    const list = thread.get("comments") as CommentList;
    if (list.toArray().every((c) => c.get("deletedAt"))) this.markThreadDeleted(thread, at);
    thread.set("updatedAt", at);
  });

  deleteThread = this.transact((options: { threadId: string }) => {
    const thread = this.thread(options.threadId);
    if (!this.auth.canDeleteThread(this.getThread(options.threadId))) {
      throw new Error("Not authorized");
    }
    const at = Date.now();
    for (const c of thread.get("comments") as CommentList) {
      if (!c.get("deletedAt")) {
        c.set("deletedAt", at);
        c.set("body", undefined);
      }
    }
    this.markThreadDeleted(thread, at);
    thread.set("updatedAt", at);
  });

  private markThreadDeleted(thread: ThreadMap, at: number): void {
    thread.set("deletedAt", at);
    thread.set("resolved", true);
    thread.set("resolvedUpdatedAt", at);
    thread.set("resolvedBy", this.userId);
  }

  resolveThread = this.transact((options: { threadId: string }) => {
    const thread = this.thread(options.threadId);
    if (!this.auth.canResolveThread(this.getThread(options.threadId))) {
      throw new Error("Not authorized");
    }
    thread.set("resolved", true);
    thread.set("resolvedUpdatedAt", Date.now());
    thread.set("resolvedBy", this.userId);
  });

  unresolveThread = this.transact((options: { threadId: string }) => {
    const thread = this.thread(options.threadId);
    if (thread.get("deletedAt")) throw new Error("Thread was deleted");
    if (!this.auth.canUnresolveThread(this.getThread(options.threadId))) {
      throw new Error("Not authorized");
    }
    thread.set("resolved", false);
    thread.set("resolvedUpdatedAt", Date.now());
  });

  addReaction = async (_options: { threadId: string; commentId: string; emoji: string }) => {
    throw new Error("Reactions are not supported");
  };

  deleteReaction = async (_options: { threadId: string; commentId: string; emoji: string }) => {
    throw new Error("Reactions are not supported");
  };
}

/** Live (not deleted) threads, in creation order. */
export function liveThreads(threads: Map<string, ThreadData>, page: boolean): ThreadData[] {
  return [...threads.values()]
    .filter((t) => isPageThread(t) === page && t.comments.some((c) => !c.deletedAt))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}
