import { useCallback, useEffect, useState } from "react";
import { timeAgo } from "../../features/memory/model/toolRecords";
import {
  createNote,
  loadNotes,
  upsertNote,
  type Note,
} from "../../features/notes/notes";
import { MarkdownPreview } from "../../features/sessions/ui/AgentMarkdown";
import { Plus } from "../../shared/ui/icons";
import { errorText, PhoneHeader, PhoneMessage } from "./PhoneParts";

/**
 * Notes on the phone: the desktop's notes, read and written through the
 * bridge's note routes (`notes_list`, `notes_get`, `notes_upsert`), the same
 * store the desktop's Notes page uses (`features/notes/notes.ts`).
 */
export function PhoneNotes() {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  /** A note being written that isn't saved yet: only Save creates it. */
  const [writingNew, setWritingNew] = useState(false);

  const reload = useCallback(() => {
    setError(null);
    loadNotes(true)
      .then(setNotes)
      .catch((reason: unknown) => setError(errorText(reason)));
  }, []);

  useEffect(reload, [reload]);

  const open = notes?.find((note) => note.id === openId) ?? null;

  const saved = (note: Note) => {
    setNotes((current) =>
      current
        ? [note, ...current.filter((item) => item.id !== note.id)]
        : [note],
    );
    setOpenId(note.id);
    setEditing(false);
    setWritingNew(false);
  };

  if (writingNew) {
    return (
      <PhoneNoteEditor
        note={null}
        onCancel={() => setWritingNew(false)}
        onSaved={saved}
      />
    );
  }
  if (open && editing) {
    return (
      <PhoneNoteEditor
        note={open}
        onCancel={() => setEditing(false)}
        onSaved={saved}
      />
    );
  }
  if (open) {
    return (
      <>
        <PhoneHeader
          title={open.title || "Untitled"}
          subtitle={`Edited ${timeAgo(open.updatedAt)}`}
          onBack={() => setOpenId(null)}
          action={
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="h-9 shrink-0 rounded-lg px-3 text-[14px] text-accent active:bg-content/10"
            >
              Edit
            </button>
          }
        />
        <div className="phone-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3 text-[15px] leading-6">
          {open.body.trim() ? (
            <MarkdownPreview text={open.body} hardBreaks />
          ) : (
            <PhoneMessage>This note is empty.</PhoneMessage>
          )}
        </div>
      </>
    );
  }
  return (
    <>
      <PhoneHeader
        title="Notes"
        action={
          <button
            type="button"
            aria-label="New note"
            onClick={() => setWritingNew(true)}
            className="flex size-10 shrink-0 items-center justify-center rounded-lg text-accent active:bg-content/10"
          >
            <Plus className="size-5" />
          </button>
        }
      />
      <div className="phone-scroll min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <PhoneMessage tone="error">{error}</PhoneMessage>
        ) : !notes ? (
          <PhoneMessage>Loading notes…</PhoneMessage>
        ) : notes.length === 0 ? (
          <PhoneMessage>No notes yet. Tap + to write one.</PhoneMessage>
        ) : (
          <ul className="flex flex-col gap-2 px-3 pt-1">
            {notes.map((note) => (
              <li key={note.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(note.id)}
                  className="phone-glass-lite flex w-full flex-col gap-0.5 rounded-2xl px-4 py-3 text-left active:scale-[0.99]"
                >
                  <span className="truncate text-[15px] font-medium">
                    {note.title || "Untitled"}
                  </span>
                  <span className="truncate text-[12px] text-content/50">
                    {timeAgo(note.updatedAt)}
                    {note.body.trim()
                      ? ` · ${note.body.trim().split("\n")[0]}`
                      : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

/** Edits `note`, or writes a new one when it is null. */
function PhoneNoteEditor({
  note,
  onCancel,
  onSaved,
}: {
  note: Note | null;
  onCancel: () => void;
  onSaved: (note: Note) => void;
}) {
  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = () => {
    setSaving(true);
    setError(null);
    const write = note
      ? upsertNote({ id: note.id, title: title.trim(), body, tags: note.tags })
      : // An empty title is made from the first line, as the desktop does.
        createNote({ title: title.trim() || undefined, body });
    write
      .then(onSaved)
      .catch((reason: unknown) => {
        setSaving(false);
        setError(errorText(reason));
      });
  };

  return (
    <>
      <PhoneHeader
        title={note ? "Edit note" : "New note"}
        onBack={onCancel}
        action={
          <button
            type="button"
            disabled={saving}
            onClick={save}
            className="h-9 shrink-0 rounded-lg px-3 text-[14px] font-medium text-accent active:bg-content/10 disabled:opacity-40"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        }
      />
      <div className="phone-scroll flex min-h-0 flex-1 flex-col gap-2 px-4 pt-3">
        {error ? (
          <p role="alert" className="text-[13px] text-red-400">
            Not saved: {error}
          </p>
        ) : null}
        <input
          aria-label="Title"
          placeholder="Title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          // 16px stops iOS zooming into the field.
          className="phone-glass-lite h-11 rounded-xl px-3 text-[16px] outline-none focus:border-accent"
        />
        <textarea
          aria-label="Note"
          placeholder="Write in Markdown…"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          className="phone-glass-lite min-h-0 flex-1 resize-none rounded-xl p-3 text-[16px] leading-6 outline-none focus:border-accent"
        />
      </div>
    </>
  );
}
