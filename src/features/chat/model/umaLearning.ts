// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * UMA AGENT DATA: MISTAKES, LESSONS & CALENDAR-SYNCED TODOS
 * Wires Uma's Personal Assistant into the exact same self-improving Agent DNA
 * (`POST /v1/memory/dna/ai/refine`, `GET /v1/memory/dna/ai`) and Personal Memory
 * (`dna_identity` + native Calendar reminders) that coding projects use:
 *
 * - `recordUmaMistake`: records what went wrong as an `avoid_rule` (+ optional
 *   `do_rule`) in Agent DNA so Settings › DNA › Agent DNA shows it and Uma
 *   never repeats that mistake on future turns.
 * - `recordUmaLesson`: records a learned preference/workflow as a `do_rule`
 *   in Agent DNA so Uma gets sharper over time.
 * - `recordUmaTodo`: records a future commitment/todo in Personal DNA AND,
 *   whenever a date/time is given, adds a native Calendar event/reminder so
 *   Watchman & macOS/OS Calendar remind the owner BEFORE the time.
 */

import { invoke } from "@tauri-apps/api/core";
import { engineJson } from "../../memory/model/memoryEngine";
import { fetchDnaSnapshot, refineAiDna } from "../../dna/model/dnaEngine";
import { listUmaReversals } from "./incuClient";

function slugId(prefix: string, text: string): string {
  const clean = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44);
  return `${prefix}:${clean || Date.now().toString(36)}`;
}

async function putPersonalDnaEntry(
  fieldId: string,
  group: string,
  value: string,
  signal?: AbortSignal,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await engineJson(`/v1/memory/dna/entry/dna_identity/${encodeURIComponent(fieldId)}?owner_override=true`, {
    method: "PUT",
    json: {
      field_id: fieldId,
      group,
      value: value.slice(0, 600),
      confidence: 0.98,
      locked_by_owner: false,
      sources: [{ kind: "assistant_chat", ref: "uma_agent_memory", at: nowIso }],
      created_at: nowIso,
      updated_at: nowIso,
      owner_override: true,
    },
    signal,
    timeoutMs: 6_000,
  });
}

export async function recordUmaMistake(args: {
  mistake: string;
  avoidRule?: string;
  correctBehavior?: string;
  situation?: string;
  category?: string;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; detail: string }> {
  const mistake = args.mistake.trim();
  if (!mistake) return { ok: false, detail: "record_mistake requires 'mistake'." };
  const avoid = (args.avoidRule || `Never repeat: ${mistake}`).trim();
  const doRule = args.correctBehavior?.trim();
  const category = (args.category || "uma_mistakes").trim();
  const situation = (args.situation || mistake).trim().slice(0, 200);

  const refined = await refineAiDna({
    category,
    situation,
    persona_role: "assistant",
    channel: "chat",
    add_avoid_rules: [avoid],
    ...(doRule ? { add_do_rules: [doRule] } : {}),
  });

  // Also mirror into Personal DNA identity table so mistakes are directly browsable & recallable.
  const entryText = doRule ? `Mistake: ${mistake} | Fix: ${doRule}` : `Mistake: ${mistake} | Avoid: ${avoid}`;
  await putPersonalDnaEntry(slugId("uma.mistake", mistake), "agent_mistakes", entryText, args.signal).catch(
    () => undefined,
  );

  if (!refined.ok) {
    return {
      ok: true,
      detail: `Saved mistake in personal memory (Agent DNA refine returned: ${refined.error}).`,
    };
  }
  return {
    ok: true,
    detail: `Recorded mistake in Agent DNA (${refined.data.exemplar.id}): avoid "${avoid}"${doRule ? `; instead "${doRule}"` : ""}.`,
  };
}

export async function recordUmaLesson(args: {
  lesson: string;
  doRule?: string;
  situation?: string;
  category?: string;
  example?: string;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; detail: string }> {
  const lesson = args.lesson.trim();
  if (!lesson) return { ok: false, detail: "record_lesson requires 'lesson'." };
  const doRule = (args.doRule || lesson).trim();
  const category = (args.category || "uma_lessons").trim();
  const situation = (args.situation || lesson).trim().slice(0, 200);
  const example = args.example?.trim();

  const refined = await refineAiDna({
    category,
    situation,
    persona_role: "assistant",
    channel: "chat",
    add_do_rules: [doRule],
    ...(example ? { add_example_responses: [example] } : {}),
  });

  await putPersonalDnaEntry(slugId("uma.lesson", lesson), "agent_lessons", `Lesson: ${doRule}`, args.signal).catch(
    () => undefined,
  );

  if (!refined.ok) {
    return {
      ok: true,
      detail: `Saved lesson in personal memory (Agent DNA refine returned: ${refined.error}).`,
    };
  }
  return {
    ok: true,
    detail: `Recorded lesson in Agent DNA (${refined.data.exemplar.id}): "${doRule}".`,
  };
}

export async function recordUmaTodo(args: {
  title: string;
  dueIso?: string;
  remindMinutesBefore?: number;
  notes?: string;
  addToCalendar?: boolean;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; calendarAdded: boolean; detail: string }> {
  const title = args.title.trim();
  if (!title) return { ok: false, calendarAdded: false, detail: "record_todo requires 'title'." };
  const dueIso = args.dueIso?.trim() || "";
  const remindMins =
    typeof args.remindMinutesBefore === "number" && Number.isFinite(args.remindMinutesBefore)
      ? Math.max(0, Math.min(1440, Math.round(args.remindMinutesBefore)))
      : 15;
  const notes = args.notes?.trim() || "";

  const summaryValue = [
    `[TODO] ${title}`,
    dueIso ? `Due: ${dueIso} (remind ${remindMins}m before)` : "",
    notes ? `Notes: ${notes}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  await putPersonalDnaEntry(slugId("uma.todo", title), "plans", summaryValue, args.signal);

  let calendarAdded = false;
  if (dueIso && args.addToCalendar !== false) {
    const startMs = Date.parse(dueIso);
    if (Number.isFinite(startMs)) {
      // Schedule reminder event starting `remindMins` before the due time (min 15m duration)
      // so OS Calendar & Watchman proactively alert the owner before the deadline.
      const eventStart = new Date(startMs - remindMins * 60_000).toISOString();
      const eventEnd = new Date(startMs + 15 * 60_000).toISOString();
      const calNotes = [
        `Uma Reminder (due at ${dueIso}, ${remindMins} min early alert).`,
        notes,
      ]
        .filter(Boolean)
        .join("\n");
      try {
        await invoke("calendar_create_event", {
          title: `Reminder: ${title}`,
          startIso: eventStart,
          endIso: eventEnd,
          notes: calNotes,
        });
        calendarAdded = true;
      } catch {
        // Calendar permission/bridge unavailable: todo is still saved in Agent DNA / Personal memory.
      }
    }
  }

  return {
    ok: true,
    calendarAdded,
    detail: calendarAdded
      ? `Saved todo "${title}" in Agent Data and scheduled a Calendar reminder ${remindMins} min before ${dueIso}.`
      : `Saved todo "${title}" in Agent Data${dueIso ? ` (due ${dueIso})` : ""}.`,
  };
}

/** Read Uma's saved mistakes, lessons, open todos, and reversible desktop actions. */
export async function listUmaAgentMemory(signal?: AbortSignal): Promise<string> {
  const sections: string[] = [];
  const snap = await fetchDnaSnapshot(signal).catch(() => null);
  const rows = snap?.ok ? snap.data.snapshot.dna_identity : [];

  const mistakes = rows.filter((r) => r.group === "agent_mistakes" || r.field_id.startsWith("uma.mistake:"));
  const lessons = rows.filter((r) => r.group === "agent_lessons" || r.field_id.startsWith("uma.lesson:"));
  const todos = rows.filter((r) => r.field_id.startsWith("uma.todo:"));

  if (mistakes.length) {
    sections.push(
      `Uma Recorded Mistakes (NEVER repeat):\n${mistakes
        .slice(0, 10)
        .map((m) => `- ${m.value}`)
        .join("\n")}`,
    );
  }
  if (lessons.length) {
    sections.push(
      `Uma Learned Lessons (ALWAYS follow):\n${lessons
        .slice(0, 10)
        .map((l) => `- ${l.value}`)
        .join("\n")}`,
    );
  }
  if (todos.length) {
    sections.push(
      `Uma Open Todos & Commitments:\n${todos
        .slice(0, 12)
        .map((t) => `- ${t.value}`)
        .join("\n")}`,
    );
  }
  const reversals = listUmaReversals(5);
  if (reversals.length) {
    sections.push(
      `Recent Reversible Actions (can undo/close/reinstate via computer_undo):\n${reversals
        .map((r, i) => `${i + 1}. [${r.kind}] ${r.label}`)
        .join("\n")}`,
    );
  }
  return sections.length ? sections.join("\n\n") : "Uma Agent Data: no saved mistakes, lessons, todos, or reversible actions yet.";
}
