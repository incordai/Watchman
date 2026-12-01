// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EMPTY_PROFILE, type ProfileState } from "../../profile/model/userProfile";
import type { Agent } from "../../spaces/model/spaces";
import {
  AGENT_DNA_TEMPLATE,
  agentDna,
  dnaEntries,
  dnaUnlocked,
  HELIX,
  HELIX_STILL_ANGLE,
  helixPairs,
  helixTurn,
  mergeUserDnaWithSnapshot,
  parseDnaTemplate,
  USER_DNA_TEMPLATE,
  userDna,
} from "./dna";
import type { DnaIdentityEntry } from "./dnaEngine";

/*
 * SETTINGS › DNA, step 1 (the owner, 2026-11-23, .incord/plans/dna-page.md): the two templates live in memory-engine.json
 * `watchman.dna`, the User one GROUPED over the owner's whole life; the page is filled only from what Watchman already keeps,
 * never invented.
 */

type RawField = Record<string, unknown>;
/** The settings file as the engine will read it: from disk, not through the bundler. */
const settingsFile = () =>
  JSON.parse(readFileSync(join(process.cwd(), "src-tauri/memory-engine.json"), "utf8")) as {
    watchman: {
      dna: { $comment?: string; user: { groups: { id: string; label: string; fields: RawField[] }[] }; agent: { fields: RawField[] } };
    };
  };

const agent = (fields: Partial<Agent> = {}): Agent => ({
  id: "agent-1",
  name: "Inbox",
  base: "email",
  instructions: "Answer within a day.",
  createdAt: 1,
  baseAt: Date.UTC(2026, 10, 20),
  instructionsAt: Date.UTC(2026, 10, 21),
  ...fields,
});

const fieldIds = (template: typeof USER_DNA_TEMPLATE) => template.flatMap((group) => group.fields.map((field) => field.id));

describe("the DNA templates in memory-engine.json", () => {
  // Fails if the block is missing, unexplained, or a group or field is malformed, repeated or names a source nothing reads.
  it("parses whole: every group and field kept, with its comment, and every `from` one the page can read", () => {
    const { dna } = settingsFile().watchman;
    expect(dna.$comment).toMatch(/DNA/);
    expect(USER_DNA_TEMPLATE.map((group) => [group.id, group.label])).toEqual(dna.user.groups.map((group) => [group.id, group.label]));
    const rawUser = dna.user.groups.flatMap((group) => group.fields);
    expect(fieldIds(USER_DNA_TEMPLATE)).toEqual(rawUser.map((field) => field.id));
    expect(fieldIds(AGENT_DNA_TEMPLATE)).toEqual(dna.agent.fields.map((field) => field.id));
    for (const [raw, template] of [
      [rawUser, USER_DNA_TEMPLATE],
      [dna.agent.fields, AGENT_DNA_TEMPLATE],
    ] as const) {
      const parsed = template.flatMap((group) => group.fields);
      expect(parsed.filter((field) => field.from).map((field) => field.from)).toEqual(raw.filter((field) => field.from).map((field) => field.from));
      expect(new Set(parsed.map((field) => field.id)).size).toBe(parsed.length);
    }
  });

  it("covers the owner's whole life, in the groups they named, the profile first", () => {
    expect(USER_DNA_TEMPLATE.map((group) => group.label)).toEqual([
      "About you",
      "People",
      "Communication",
      "Food and drink",
      "Travel",
      "Hobbies and gear",
      "Driving",
      "Places and nightlife",
      "Plans and goals",
      "Routines",
      "Work",
    ]);
    const group = (id: string) => USER_DNA_TEMPLATE.find((item) => item.id === id)!.fields;
    expect(group("profile").map((field) => field.from)).toEqual([
      "profile.name",
      "profile.place",
      "profile.country",
      "profile.dob",
      "profile.job",
      "profile.interests",
    ]);
    // A person is a name, how they relate to the owner and a short note.
    for (const field of group("people")) expect(field.entry).toEqual(["name", "relation", "note"]);
    expect(group("hobbies").map((field) => field.label)).toEqual(["Hobbies", "Gear they own", "Gear they are missing"]);
    expect(group("work").map((field) => field.label)).toEqual(["Work style", "Skills", "Tools and stack"]);
    // Nothing outside the profile has a source yet: it is filled later by the engine's DNA store, never guessed.
    expect(USER_DNA_TEMPLATE.filter((item) => item.id !== "profile").every((item) => item.fields.every((field) => !field.from))).toBe(true);
  });

  it("keeps the Agent DNA one plain list: its base, instructions and playbook", () => {
    expect(AGENT_DNA_TEMPLATE).toHaveLength(1);
    expect(AGENT_DNA_TEMPLATE[0]!.label).toBe("");
    expect(AGENT_DNA_TEMPLATE[0]!.fields.map((field) => field.label)).toEqual([
      "Base",
      "Instructions",
      "Strengths",
      "Mistakes to avoid",
      "The owner's rules for it",
      "How it works best",
    ]);
  });

  it("drops a malformed or repeated group or field and fills nothing from an unknown source", () => {
    expect(
      parseDnaTemplate({
        groups: [
          { id: "g", label: "G", fields: [{ id: "a", label: "A", from: "profile.name" }, { label: "no id" }, null, { id: "b", label: "B", from: "chats.everything" }] },
          { id: "g", label: "Again", fields: [{ id: "c", label: "C" }] },
          { id: "h", label: "H", fields: [{ id: "a", label: "A twice" }] },
          { label: "no id", fields: [{ id: "d", label: "D" }] },
        ],
      }),
    ).toEqual([{ id: "g", label: "G", fields: [{ id: "a", label: "A", from: "profile.name" }, { id: "b", label: "B" }] }]);
    expect(parseDnaTemplate({ fields: [{ id: "a", label: "A" }] })).toEqual([{ id: "", label: "", fields: [{ id: "a", label: "A" }] }]);
    expect(parseDnaTemplate(undefined)).toEqual([]);
  });
});

describe("the User DNA", () => {
  const saved: ProfileState = {
    status: "saved",
    profile: { ...EMPTY_PROFILE, name: "Ravi", place: "Pune", interests: ["chess", " music "] },
    line: "Ravi",
    savedAt: Date.UTC(2026, 10, 23),
  };

  // Fails if a field is filled that the profile does not hold, or an empty profile field is shown as known.
  it("fills exactly the profile's known fields, with the profile as the source and its save time", () => {
    const entries = dnaEntries(userDna(saved));
    expect(entries.filter((entry) => entry.value !== null).map((entry) => [entry.id, entry.value])).toEqual([
      ["name", "Ravi"],
      ["place", "Pune"],
      ["interests", "chess, music"],
    ]);
    for (const entry of entries.filter((item) => item.value !== null)) {
      expect(entry.source).toMatch(/profile/i);
      expect(entry.at).toBe(Date.UTC(2026, 10, 23));
    }
    expect(entries.filter((entry) => entry.value === null).every((entry) => entry.source === null && entry.at === null)).toBe(true);
    // Every group is there, in order, even with nothing known in it.
    expect(userDna(saved).map((section) => section.id)).toEqual(USER_DNA_TEMPLATE.map((group) => group.id));
  });

  it("knows nothing without a saved profile", () => {
    for (const state of [{ status: "loading" }, { status: "none" }, { status: "unavailable" }] as ProfileState[]) {
      expect(dnaEntries(userDna(state)).every((entry) => entry.value === null)).toBe(true);
    }
  });

  it("merges live dna_identity entries by field_id or group.field_id, preserving lock, confidence, and provenance", () => {
    const workGroup = USER_DNA_TEMPLATE.find((g) => g.id === "work")!;
    const toolsField = workGroup.fields.find((f) => f.label === "Tools and stack")!;
    const identityEntries: DnaIdentityEntry[] = [
      {
        field_id: "skills",
        group: "work",
        value: "Rust, TypeScript, Tauri",
        confidence: 0.94,
        locked_by_owner: true,
        sources: [{ kind: "owner_edit", ref: "watchman/settings/dna", at: "2026-11-30T14:00:00Z" }],
        created_at: "2026-11-30T14:00:00Z",
        updated_at: "2026-11-30T14:00:00Z",
      },
      {
        field_id: `${workGroup.id}.${toolsField.id}`,
        group: workGroup.id,
        value: "Inmem, Watchman, Redb",
        confidence: 0.85,
        locked_by_owner: false,
        sources: [{ kind: "chat_turn", ref: "personal/conv-1#2", at: "2026-11-29T10:00:00Z" }],
        created_at: "2026-11-29T10:00:00Z",
        updated_at: "2026-11-29T10:00:00Z",
      },
      {
        field_id: "place",
        group: "profile",
        value: "Old Superseded City",
        confidence: 0.5,
        locked_by_owner: false,
        sources: [],
        superseded_by: "new-id",
        created_at: "2026-11-20T00:00:00Z",
        updated_at: "2026-11-20T00:00:00Z",
      },
    ];

    const merged = dnaEntries(userDna(saved, USER_DNA_TEMPLATE, identityEntries));
    const skills = merged.find((e) => e.id === "skills")!;
    expect(skills.value).toBe("Rust, TypeScript, Tauri");
    expect(skills.locked).toBe(true);
    expect(skills.fromEngine).toBe(true);
    expect(skills.confidence).toBeCloseTo(0.94);
    expect(skills.source).toBe("Edited by you");
    expect(skills.at).toBe(Date.parse("2026-11-30T14:00:00Z"));

    const tools = merged.find((e) => e.id === toolsField.id)!;
    expect(tools.value).toBe("Inmem, Watchman, Redb");
    expect(tools.locked).toBe(false);
    expect(tools.fromEngine).toBe(true);
    expect(tools.engineFieldId).toBe(`${workGroup.id}.${toolsField.id}`);
    expect(tools.source).toBe("Observed from chat");

    // Superseded entry is ignored so profile value stays intact.
    expect(merged.find((e) => e.id === "place")!.value).toBe("Pune");

    // Direct merge helper works identically.
    const viaHelper = dnaEntries(mergeUserDnaWithSnapshot(userDna(saved), identityEntries));
    expect(viaHelper.find((e) => e.id === "skills")!.value).toBe("Rust, TypeScript, Tauri");
  });
});

describe("an Agent DNA", () => {
  it("is the agent's base and instructions, each with its own time, and nothing else yet", () => {
    const entries = dnaEntries(agentDna(agent()));
    expect(entries.filter((entry) => entry.value !== null).map((entry) => [entry.id, entry.value, entry.at])).toEqual([
      ["base", "Email", Date.UTC(2026, 10, 20)],
      ["instructions", "Answer within a day.", Date.UTC(2026, 10, 21)],
    ]);
  });

  it("says not known for a missing base or blank instructions, and keeps no date it does not have", () => {
    expect(dnaEntries(agentDna(agent({ base: null, instructions: "  " }))).every((entry) => entry.value === null)).toBe(true);
    const old = dnaEntries(agentDna(agent({ baseAt: undefined, instructionsAt: undefined })));
    expect(old.filter((entry) => entry.value !== null).map((entry) => entry.at)).toEqual([null, null]);
  });
});

describe("the helix and the gate", () => {
  // Fails if a reduced-motion helix still turns.
  it("stands still under reduced motion and turns slowly otherwise", () => {
    expect(helixTurn(0, true)).toBe(HELIX_STILL_ANGLE);
    expect(helixTurn(37, true)).toBe(HELIX_STILL_ANGLE);
    expect(helixTurn(6, false)).toBeGreaterThan(helixTurn(0, false));
  });

  it("lays one base pair per field, top to bottom, centred on the axis, no taller than the helix may grow", () => {
    const count = dnaEntries(userDna({ status: "none" })).length;
    const pairs = helixPairs(count);
    expect(pairs).toHaveLength(count);
    expect(pairs[0]!.y).toBeCloseTo(-pairs[count - 1]!.y);
    expect(pairs[0]!.y).toBeGreaterThan(pairs[1]!.y);
    expect(pairs[0]!.y - pairs[count - 1]!.y).toBeLessThanOrEqual(HELIX.height + 1e-9);
    // A short template keeps the full step.
    expect(helixPairs(6)[0]!.y - helixPairs(6)[1]!.y).toBeCloseTo(HELIX.rise);
  });

  it("is open until the owner names the plan source", () => {
    expect(dnaUnlocked()).toBe(true);
  });
});
