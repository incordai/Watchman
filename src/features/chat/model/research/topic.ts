// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * What the last-30-days stage searches for. Research's planner model
 * (research.ts `planPrompt` / `parsePlan`) names the question's subject in a
 * few search words (`topic`); this splits it into the primary entity (what
 * the research is about: grounding in scoring.ts keys on its head word) and
 * the intent modifier (what the user wants to know: "review", "use cases"),
 * and fans it out into a few keyword subqueries. Without a planned topic the
 * question itself is boiled down to one.
 */

export type Intent = "general" | "comparison" | "prediction" | "experience";
export type Depth = "quick" | "default" | "deep";

export type Subquery = {
  query: string;
  /** The primary subquery asks every source; the others only the discussion sources. */
  primary: boolean;
};

export type TopicPlan = {
  /** The topic as planned (or boiled down from the question). */
  topic: string;
  entity: string;
  /** The entities an item may name to count as on topic: the entity, or each side of a comparison. */
  entities: string[];
  intent: Intent;
  subqueries: Subquery[];
};

/** Words that say what the user wants to know, not what the subject is. Longest first. */
const INTENT_MODIFIERS = [
  "how people use",
  "how i use",
  "production use",
  "in practice",
  "real world",
  "real-world",
  "use cases",
  "use case",
  "experiences",
  "experience",
  "worth it",
  "workflows",
  "workflow",
  "examples",
  "example",
  "tutorials",
  "tutorial",
  "reviews",
  "review",
  "opinions",
  "opinion",
  "production",
  "applications",
  "comparison",
  "problems",
  "issues",
  "predictions",
  "prediction",
  "forecast",
  "odds",
];

/** Question and filler words that are never the subject. */
const FILLER = new Set(
  (
    "a an the and or of to in on for with about at by from into is are was were be been being do does did " +
    "what whats what's which who whom how why when where whether there their them they it its this that these those " +
    "can could should would will shall may might must i me my we our you your us any some " +
    "tell show find give explain know think thoughts saying say said people folks everyone anyone " +
    "latest recent recently lately new news happening going on current currently now today " +
    "last past month months week weeks days day year reddit hn online internet community discussion discussions please"
  ).split(" "),
);

const SUBQUERY_CAP: Record<Depth, number> = { quick: 1, default: 2, deep: 3 };
const MAX_TOPIC_WORDS = 6;

const COMPARISON = /\s+(?:vs\.?|versus|compared (?:to|with))\s+/i;
const PREDICTION = /\b(odds|predict(?:ion|ions)?|forecast|chances?|election|will .{1,40} win|price of)\b/i;

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The topic with trailing intent modifiers and punctuation stripped: the brand or proper-noun core. */
export function primaryEntity(topic: string): string {
  let text = collapse(topic).replace(/[?.!,;:]+$/, "");
  for (let changed = true; changed; ) {
    changed = false;
    for (const modifier of INTENT_MODIFIERS) {
      const re = new RegExp(`(?:\\s+(?:and|or|&|,))?\\s*\\b${modifier.replace(/[-]/g, "\\-")}$`, "i");
      const shortened = text.replace(re, "").replace(/[\s,&]+$/, "");
      if (shortened !== text && shortened) {
        text = shortened;
        changed = true;
      }
    }
  }
  return text;
}

/** Whether the topic carries an intent modifier anywhere. */
export function hasIntentModifier(topic: string): boolean {
  const lower = ` ${topic.toLowerCase()} `;
  return INTENT_MODIFIERS.some((modifier) => lower.includes(` ${modifier} `) || lower.includes(` ${modifier}?`));
}

export function intentOf(topic: string): Intent {
  if (COMPARISON.test(topic)) return "comparison";
  if (PREDICTION.test(topic)) return "prediction";
  if (hasIntentModifier(topic)) return "experience";
  return "general";
}

/**
 * A question boiled down to search words when the planner named no topic:
 * question words and filler dropped, the rest kept in order (case kept, so
 * "Tauri 2" stays a name), at most a few words.
 */
export function topicFromQuestion(question: string): string {
  const words = collapse(question.replace(/[?!.,;:()"“”]+/g, " "))
    .split(" ")
    .filter((word) => word && !FILLER.has(word.toLowerCase()));
  return words.slice(0, MAX_TOPIC_WORDS).join(" ");
}

/** The planned topic (or the question boiled down), split and fanned out into subqueries. */
export function planTopic(plannedTopic: string | null | undefined, question: string, depth: Depth = "default"): TopicPlan {
  const topic = collapse(plannedTopic ?? "").slice(0, 120) || topicFromQuestion(question);
  const intent = intentOf(topic);
  const entity = primaryEntity(topic);
  const queries: string[] = [];
  let entities = [entity];
  if (intent === "comparison") {
    const sides = topic.split(COMPARISON).map((side) => primaryEntity(side)).filter(Boolean);
    queries.push(topic, ...sides);
    entities = sides.length ? sides : entities;
  } else if (intent === "prediction") {
    queries.push(entity, `${entity} odds`);
  } else if (intent === "experience") {
    queries.push(entity, `${entity} experience`, `${entity} workflow`);
  } else {
    queries.push(entity);
    if (topic.toLowerCase() !== entity.toLowerCase()) queries.push(topic);
  }
  const seen = new Set<string>();
  const subqueries = queries
    .map(collapse)
    .filter((query) => query && !seen.has(query.toLowerCase()) && seen.add(query.toLowerCase()))
    .slice(0, SUBQUERY_CAP[depth])
    .map((query, i) => ({ query, primary: i === 0 }));
  return { topic, entity, entities, intent, subqueries };
}
