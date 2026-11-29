// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useDecisionFooterSlot } from "../../../app/shell/decisionFooterSlot";
import { noticeGroup, useNoticeLayer } from "../../../app/shell/noticeLayer";
import {
  loadNotificationsEnabled,
  NOTIFICATIONS_CHANGE_EVENT,
} from "../../notifications/model/notifications";
import { projectName } from "../../../shared/lib/paths";
import { sessionDisplayTitle } from "../model/session";
import {
  formatReminderTime,
  reminderTime,
  type SessionReminder,
} from "../model/sessionReminders";
import { ExplorerMenu } from "../../files/ui/ExplorerMenu";
import { Clock, X } from "../../../shared/ui/icons";
import { NoticeDetails } from "../../../shared/ui/NoticeDetails";
import {
  MinimizeButton,
  MinimizedChipRow,
} from "../../../shared/ui/NoticeMinimize";
import { sessionReminderPresets } from "./sessionReminderPresets";

const NOTHING_CLOSED = { error: null, reminders: new Set<string>() };

/** One reminder coming due: the same session snoozed to later is a new one. */
const reminderKey = (reminder: SessionReminder) =>
  `${reminder.sessionId}@${reminder.dueAt}`;

function subscribeNotifications(callback: () => void) {
  window.addEventListener(NOTIFICATIONS_CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(NOTIFICATIONS_CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function ReminderNotices({
  reminders,
  error,
  onOpen,
  onSnooze,
  onDismiss,
  onRetry,
  onOpenSettings,
}: {
  reminders: SessionReminder[];
  error: string | null;
  onOpen: (reminder: SessionReminder) => void;
  onSnooze: (ids: readonly string[], dueAt: number) => void;
  onDismiss: (ids: readonly string[], expectedDueAt?: number) => void;
  onRetry: () => void;
  onOpenSettings: () => void;
}) {
  const [snooze, setSnooze] = useState<{
    reminder: SessionReminder;
    x: number;
    y: number;
  } | null>(null);
  const notifications = useSyncExternalStore(
    subscribeNotifications,
    loadNotificationsEnabled,
  );
  // What the X closed: the error then showing and the reminders then due.
  // The card comes back for a different error, for the same one after a load
  // that worked (a new failure), after Retry, or for a reminder that came due
  // since. Closing only hides the card: the reminders stay due.
  const [closed, setClosed] = useState<{
    error: string | null;
    reminders: ReadonlySet<string>;
  }>(NOTHING_CLOSED);
  if (error == null && closed.error != null) {
    setClosed({ ...closed, error: null });
  }
  const [minimized, setMinimized] = useState(false);
  const showError = error != null && error !== closed.error;
  const showReminders = reminders.some(
    (reminder) => !closed.reminders.has(reminderKey(reminder)),
  );
  const visible = showError || showReminders;
  // Due reminders share the floating stack with other notices.
  const layer = useNoticeLayer();
  const footerSlot = useDecisionFooterSlot();
  if (!visible || !layer) return null;
  const chips = minimized
    ? [
        {
          key: "due-reminders",
          label: reminders.length ? `Reminders (${reminders.length})` : "Reminders",
          title: "Due reminders",
          urgent: showError,
          onRestore: () => setMinimized(false),
        },
      ]
    : [];
  const snoozing =
    !minimized &&
    snooze &&
    reminders.some(
      (reminder) =>
        reminder.sessionId === snooze.reminder.sessionId &&
        reminder.dueAt === snooze.reminder.dueAt,
    )
      ? snooze
      : null;

  return (
    <>
      {footerSlot && chips.length > 0 ? createPortal(<MinimizedChipRow items={chips} />, footerSlot) : null}
      {!minimized || !footerSlot
        ? createPortal(
            <div {...noticeGroup("reminder")}>
              {minimized ? (
                <MinimizedChipRow items={chips} />
              ) : (
                <section
                  data-notice
                  aria-label="Due reminders"
                  className="liquid-glass pointer-events-auto overflow-hidden rounded-xl text-content"
                >
                  <div className="flex items-center gap-2 border-b border-stroke px-3 py-2.5">
                    <Clock className="size-3.5 text-amber-400" strokeWidth={1.75} />
                    <span className="flex-1 text-[12px] font-semibold">
                      Due reminders
                    </span>
                    <span role="status" className="text-[11px] text-content/50">
                      {reminders.length || ""}
                    </span>
                    <MinimizeButton onMinimize={() => setMinimized(true)} />
                    <button
                      type="button"
                      aria-label="Dismiss due reminders"
                      title="Close"
                      onClick={() =>
                        setClosed({
                          error: showError ? error : closed.error,
                          reminders: new Set(reminders.map(reminderKey)),
                        })
                      }
                      className="-mr-1 grid size-6 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
            {showError ? (
              <div role="alert" className="px-3 py-2 text-[12px] text-content/70">
                Your reminders did not load. Press Retry to try again.{" "}
                <button
                  type="button"
                  className="underline"
                  onClick={() => {
                    setClosed({ ...closed, error: null });
                    onRetry();
                  }}
                >
                  Retry
                </button>
                <NoticeDetails text={error ?? ""} />
              </div>
            ) : null}
            <div className="max-h-[min(320px,50vh)] overflow-y-auto overscroll-none divide-y divide-stroke">
              {reminders.map((reminder) => (
                <article key={reminder.sessionId} className="px-3 py-2.5">
                  <button
                    className="block w-full text-left"
                    onClick={() => onOpen(reminder)}
                  >
                    <span className="block truncate text-[13px] font-medium hover:underline">
                      {sessionDisplayTitle(reminder.title, reminder.harness)}
                    </span>
                    <span
                      className="mt-1 block truncate text-[11px] text-content/50"
                      title={formatReminderTime(reminder.dueAt)}
                    >
                      {projectName(reminder.cwd)} ·{" "}
                      {formatReminderTime(reminder.dueAt)}
                    </span>
                  </button>
                  <div className="mt-2 flex items-center gap-1.5 text-[11px]">
                    <button
                      className="rounded-md bg-content/10 px-2 py-1 hover:bg-content/15"
                      onClick={() => onOpen(reminder)}
                    >
                      Open session
                    </button>
                    <button
                      aria-haspopup="menu"
                      aria-expanded={
                        snooze?.reminder.sessionId === reminder.sessionId
                      }
                      className="rounded-md px-2 py-1 text-content/65 hover:bg-content/10"
                      onClick={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        setSnooze({ reminder, x: rect.left, y: rect.bottom + 4 });
                      }}
                    >
                      Snooze
                    </button>
                    <button
                      className="ml-auto rounded-md px-2 py-1 text-content/50 hover:bg-content/10"
                      onClick={() =>
                        onDismiss([reminder.sessionId], reminder.dueAt)
                      }
                    >
                      Dismiss
                    </button>
                  </div>
                </article>
              ))}
            </div>
            {!notifications && reminders.length ? (
              <button
                className="w-full border-t border-stroke px-3 py-2 text-left text-[11px] text-content/50 hover:text-content"
                onClick={onOpenSettings}
              >
                Desktop alerts are off. Enable in Settings.
              </button>
              ) : null}
                </section>
              )}
            </div>,
            layer,
          )
        : null}
      {/* Over the page, outside the stack, whose groups leave the pointer to their cards. */}
      {snoozing
        ? createPortal(
            <ExplorerMenu
              x={snoozing.x}
              y={snoozing.y}
              items={sessionReminderPresets()}
              ariaLabel="Snooze reminder"
              onClose={() => setSnooze(null)}
              onPick={(id) => {
                const dueAt = reminderTime(id);
                if (dueAt != null) onSnooze([snoozing.reminder.sessionId], dueAt);
                setSnooze(null);
              }}
            />,
            document.body,
          )
        : null}
    </>
  );
}
