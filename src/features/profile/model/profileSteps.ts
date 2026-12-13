// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Step-by-step profile onboarding steps for the compact Chat strip (`ProfileCard`),
 * with voice-friendly normalization so users can answer each step by typing OR speaking
 * without any popup modal or bulky multi-field form in Chat.
 */

import type { UserProfile } from "./userProfile";

export type ProfileStepKey = "name" | "place" | "country" | "job" | "interests" | "dob";

export interface ProfileStepSpec {
  key: ProfileStepKey;
  title: string;
  question: (assistantName: string) => string;
  placeholder: string;
  required?: boolean;
  inputType?: "text" | "date";
  autoComplete?: string;
}

export const PROFILE_STEPS: readonly ProfileStepSpec[] = [
  {
    key: "name",
    title: "Name",
    question: (assistantName) => `What should ${assistantName} call you?`,
    placeholder: "Type or speak your name",
    required: true,
    autoComplete: "name",
  },
  {
    key: "place",
    title: "City",
    question: () => "Where do you live?",
    placeholder: "City (e.g. Austin) — or Skip",
  },
  {
    key: "country",
    title: "Country",
    question: () => "Which country are you in?",
    placeholder: "Country — or Skip",
    autoComplete: "country-name",
  },
  {
    key: "job",
    title: "Work",
    question: () => "What do you do?",
    placeholder: "Your work or role — or Skip",
    autoComplete: "organization-title",
  },
  {
    key: "interests",
    title: "Interests",
    question: () => "What topics or hobbies are you into?",
    placeholder: "e.g. AI, chess, music — or Skip",
  },
  {
    key: "dob",
    title: "Birthday",
    question: () => "Optional: your date of birth?",
    placeholder: "YYYY-MM-DD — or Skip",
    inputType: "date",
  },
];

export type SpokenStepNav = "skip" | "next" | "back" | "done" | null;

/** Detect short spoken navigation cues during step-by-step voice profile setup. */
export function detectSpokenStepNav(transcript: string): SpokenStepNav {
  const norm = transcript
    .toLowerCase()
    .replace(/[.,!?;:"'()-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!norm) return null;
  if (norm === "skip" || norm === "skip it" || norm === "skip this" || norm === "pass") {
    return "skip";
  }
  if (norm === "next" || norm === "next step" || norm === "continue") {
    return "next";
  }
  if (norm === "back" || norm === "go back" || norm === "previous") {
    return "back";
  }
  if (norm === "done" || norm === "finish" || norm === "save" || norm === "save it" || norm === "thats all" || norm === "that s all") {
    return "done";
  }
  return null;
}

/**
 * Clean natural spoken replies into crisp field values:
 * - name: "My name is Ravikash." -> "Ravikash"
 * - place: "I live in Austin." -> "Austin"
 * - country: "I am in United States." -> "United States"
 * - job: "I work as an AI founder." -> "AI founder"
 * - interests: "I like chess and robotics." -> "chess, robotics"
 */
export function cleanSpokenProfileValue(key: ProfileStepKey, transcript: string): string {
  let text = transcript.trim().replace(/[.!?]+$/g, "").trim();
  if (!text) return "";

  if (key === "name") {
    text = text
      .replace(/^(?:hi|hello|hey)(?:\s+uma)?[,.\s]+/i, "")
      .replace(/^(?:my\s+name\s+is|i\s+am|i'm|im|call\s+me|this\s+is|it's|its)\s+/i, "")
      .trim();
    return text;
  }

  if (key === "place") {
    text = text
      .replace(/^(?:i\s+live\s+in|i'm\s+in|im\s+in|i\s+am\s+in|i'm\s+from|from|in|city\s+is)\s+/i, "")
      .trim();
    return text;
  }

  if (key === "country") {
    text = text
      .replace(/^(?:i\s+live\s+in|i'm\s+in|im\s+in|i\s+am\s+in|i'm\s+from|from|country\s+is|in)\s+/i, "")
      .trim();
    return text;
  }

  if (key === "job") {
    text = text
      .replace(/^(?:i\s+work\s+as\s+(?:an?\s+)?|i\s+am\s+(?:an?\s+)?|i'm\s+(?:an?\s+)?|im\s+(?:an?\s+)?|my\s+(?:job|role|work)\s+is\s+(?:an?\s+)?)/i, "")
      .trim();
    return text;
  }

  if (key === "interests") {
    text = text
      .replace(/^(?:my\s+interests?\s+(?:are|is)|i\s+like|i\s+love|i'm\s+into|i\s+am\s+into|i\s+enjoy)\s+/i, "")
      .replace(/\s+and\s+/gi, ", ")
      .replace(/\s*,\s*/g, ", ")
      .trim();
    return text;
  }

  if (key === "dob") {
    const iso = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    return iso ? iso[1]! : text;
  }

  return text;
}

export function stepValueFromDraft(draft: UserProfile, interestsRaw: string, key: ProfileStepKey): string {
  if (key === "interests") return interestsRaw;
  return draft[key];
}
