// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useRef, useState, type FormEvent } from "react";
import { MessageSquare } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { IS_LINUX, IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { readAppVersion } from "../../../app/model/updater";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import {
  FEEDBACK_KINDS,
  FEEDBACK_MAX_TEXT,
  loadFeedbackEmail,
  looksLikeEmail,
  saveFeedbackEmail,
  sendFeedback,
  type FeedbackKind,
} from "../model/feedback";

const ERROR_KEY = "feedback";

function platformName(): string {
  return IS_WIN ? "Windows" : IS_MAC ? "macOS" : IS_LINUX ? "Linux" : "an unknown system";
}

/**
 * Report an issue, from the footer (`app/shell/UsageFooter.tsx`): an icon that
 * opens a short form — what kind, what happened, an address for the reply —
 * and sends it to the Incord team (`model/feedback.ts`).
 */
export function FeedbackButton() {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label="Report an issue"
        title="Report an issue"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="grid size-5 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content"
      >
        <MessageSquare className="size-3.5" strokeWidth={1.75} />
      </button>
      {open ? (
        <Popover
          anchor={anchor}
          side="top"
          align="start"
          width={340}
          role="dialog"
          aria-label="Report an issue"
          autoFocus
          onDismiss={() => setOpen(false)}
          className="p-3"
        >
          <FeedbackForm onDone={() => setOpen(false)} />
        </Popover>
      ) : null}
    </>
  );
}

function FeedbackForm({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [text, setText] = useState("");
  const [email, setEmail] = useState(loadFeedbackEmail);
  const [withSystem, setWithSystem] = useState(true);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const emailOk = looksLikeEmail(email);
  const canSend = !sending && text.trim().length > 0 && emailOk;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      const diagnostics = withSystem ? { version: await readAppVersion(), platform: platformName() } : null;
      await sendFeedback({ kind, text, email, diagnostics });
      saveFeedbackEmail(email);
      clearError(ERROR_KEY);
      setSent(true);
    } catch (reason) {
      const why = reasonText(reason);
      setError(why);
      reportError(ERROR_KEY, "Couldn't send the report", {
        say: "Your report was not sent. Check your internet connection, then try again.",
        details: why,
      });
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <div role="status" className="flex flex-col gap-2 text-[12px] text-content/70">
        <p>Thanks, it's sent to the Incord team. A copy is on its way to {email.trim()}.</p>
        <button type="button" className="btn btn-sm self-end" onClick={onDone}>
          Close
        </button>
      </div>
    );
  }

  return (
    <form className="flex flex-col gap-2 text-[12px]" onSubmit={(event) => void submit(event)}>
      <div className="text-[13px] font-medium text-content">Report an issue</div>
      <div role="radiogroup" aria-label="What kind" className="flex gap-1">
        {FEEDBACK_KINDS.map((item) => (
          <button
            key={item.value}
            type="button"
            role="radio"
            aria-checked={kind === item.value}
            onClick={() => setKind(item.value)}
            className={`rounded-md px-2 py-0.5 ${
              kind === item.value ? "bg-selection text-content" : "text-content/55 hover:text-content"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <textarea
        aria-label="What happened"
        placeholder="What happened, and what did you expect?"
        value={text}
        maxLength={FEEDBACK_MAX_TEXT}
        rows={5}
        onChange={(event) => setText(event.target.value)}
        className="resize-none rounded-md border border-content/10 bg-transparent px-2 py-1.5 text-content outline-none placeholder:text-content/35 focus:border-content/20"
      />
      <label className="flex h-7 items-center rounded-md border border-content/10 px-2 focus-within:border-content/20">
        <input
          type="email"
          aria-label="Your email"
          placeholder="Your email, for the reply"
          autoComplete="email"
          spellCheck={false}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-content outline-none placeholder:text-content/35"
        />
      </label>
      <label className="flex items-center gap-2 text-content/60">
        <input type="checkbox" checked={withSystem} onChange={(event) => setWithSystem(event.target.checked)} />
        Include the Watchman version and system
      </label>
      {error ? (
        <p role="alert" className="text-red-400">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-1.5">
        <button type="button" className="btn btn-sm" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary" disabled={!canSend}>
          {sending ? "Sending…" : "Send"}
        </button>
      </div>
    </form>
  );
}
