// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { CLOUD_API } from "../../../config/engineApi";
import { memoryServer } from "../../account/model/memoryServer";

/**
 * Report an issue: the footer form (`ui/FeedbackButton.tsx`) sends a short
 * report to the Incord gateway's open contact route (`CLOUD_API.contact`)
 * through the shell (`src-tauri/src/cloud_session.rs` cloud_contact), which
 * mails it to the team with the gateway's own mail provider. No sign-in is
 * needed and no mail key is in Watchman.
 */

export type FeedbackKind = "bug" | "idea" | "question";

export const FEEDBACK_KINDS: readonly { value: FeedbackKind; label: string }[] = [
  { value: "bug", label: "Problem" },
  { value: "idea", label: "Idea" },
  { value: "question", label: "Question" },
];

/**
 * The longest report text the form takes. The gateway caps a message at 5,000
 * characters (`server/src/http/handlers/contact.rs` MAX_MESSAGE); the rest is
 * left for the kind line and the version line added around it.
 */
export const FEEDBACK_MAX_TEXT = 4_500;

/** Where the sender's address is remembered, on this computer only. */
const EMAIL_KEY = "watchman.feedbackEmail";

export type FeedbackDiagnostics = { version: string; platform: string };

/** The message the team receives: the kind, the text, then (if allowed) the version and system. */
export function feedbackMessage(
  kind: FeedbackKind,
  text: string,
  diagnostics: FeedbackDiagnostics | null,
): string {
  const label = FEEDBACK_KINDS.find((item) => item.value === kind)?.label ?? "Feedback";
  const parts = [`[Watchman · ${label}]`, text.trim()];
  if (diagnostics) parts.push(`— Watchman ${diagnostics.version} on ${diagnostics.platform}`);
  return parts.join("\n\n");
}

/** The same structural check the gateway makes, so a typo is caught before sending. */
export function looksLikeEmail(value: string): boolean {
  const email = value.trim();
  if (email.length < 3 || email.length > 254 || /\s/.test(email)) return false;
  const parts = email.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  return local.length > 0 && domain.length >= 3 && domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}

export async function sendFeedback(input: {
  kind: FeedbackKind;
  text: string;
  email: string;
  diagnostics: FeedbackDiagnostics | null;
}): Promise<void> {
  await invoke("cloud_contact", {
    base: memoryServer().gateway,
    path: CLOUD_API.contact,
    name: "",
    email: input.email.trim(),
    message: feedbackMessage(input.kind, input.text, input.diagnostics),
  });
}

export function loadFeedbackEmail(): string {
  try {
    return localStorage.getItem(EMAIL_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveFeedbackEmail(email: string): void {
  try {
    localStorage.setItem(EMAIL_KEY, email.trim());
  } catch {
    // Private storage off: the address is simply asked for again next time.
  }
}
