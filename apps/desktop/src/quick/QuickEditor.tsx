import "@blocknote/mantine/style.css";
import { withCollaboration } from "@blocknote/core/yjs";
import { BlockNoteView } from "@blocknote/mantine";
import { useCreateBlockNote } from "@blocknote/react";
import { useEffect, useState } from "react";
import type { NoteMeta } from "../lib/ipc";
import { NoteSync } from "../lib/noteSync";
import { LIGHT_THEME } from "../main/NoteEditor";

function message(err: unknown): string {
  return err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
}

/** A pinned note's blocks, editable in place (checklists can be ticked). No title, no comments. */
export function QuickEditor(props: {
  note: NoteMeta;
  userName: string;
  onError: (message: string) => void;
}) {
  const { note, onError } = props;
  const [sync, setSync] = useState<NoteSync | null>(null);

  useEffect(() => {
    let alive = true;
    let opened: NoteSync | null = null;
    NoteSync.open(note.id)
      .then((s) => {
        if (alive) {
          opened = s;
          setSync(s);
        } else void s.close();
      })
      .catch((err: unknown) => onError(`Could not open the note: ${message(err)}`));
    return () => {
      alive = false;
      setSync(null);
      opened?.close().catch((err: unknown) => onError(`Could not save: ${message(err)}`));
    };
  }, [note.id, onError]);

  return sync ? <Editor sync={sync} userName={props.userName} /> : null;
}

function Editor(props: { sync: NoteSync; userName: string }) {
  const editor = useCreateBlockNote(
    withCollaboration({
      collaboration: {
        fragment: props.sync.fragment,
        user: { name: props.userName, color: "#b97a1c" },
      },
    }),
    [props.sync, props.userName],
  );
  return (
    <BlockNoteView
      editor={editor}
      theme={{ light: LIGHT_THEME, dark: LIGHT_THEME }}
      className="block-editor quick-editor"
      slashMenu={false}
      sideMenu={false}
      comments={false}
    />
  );
}
