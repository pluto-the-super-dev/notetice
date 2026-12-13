import { Check } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useState } from "react";

/** Inline folder name field on ink: Enter or blur saves, Escape cancels (`onDone(null)`). */
export function FolderNameForm(props: {
  initial: string;
  label: string;
  onDone: (name: string | null) => void;
}) {
  const [name, setName] = useState(props.initial);
  const [done, setDone] = useState(false);
  const finish = (value: string | null) => {
    // Enter submits and then blurs; report once.
    if (done) return;
    setDone(true);
    props.onDone(value);
  };
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    finish(name.trim() || null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "Escape") finish(null);
  };
  return (
    <form
      className="folder-form"
      onSubmit={submit}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: the field appears because the user asked for it
        autoFocus
        aria-label={props.label}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => submit()}
      />
      <button type="submit" className="icon-button on-ink" aria-label="Save folder name">
        <Check size={14} aria-hidden="true" />
      </button>
    </form>
  );
}
