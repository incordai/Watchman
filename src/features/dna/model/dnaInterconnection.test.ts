// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  dnaEntries,
  knownCount,
  readMediaSharingPolicy,
  readRelationshipAliases,
  stripStructuredRelationshipNotes,
  userDna,
  writeMediaSharingPolicy,
  writeRelationshipAliases,
} from "./dna";
import { EMPTY_DNA_SNAPSHOT, type DnaSnapshot } from "./dnaEngine";
import type { ProfileState } from "../../profile/model/userProfile";

const SAVED_PROFILE: ProfileState = {
  status: "saved",
  line: "Ravi · Santa Rosa, Honduras · AI Developer",
  savedAt: 1796340000000,
  privacyProtected: true,
  profile: {
    name: "Ravi",
    place: "Santa Rosa",
    country: "Honduras",
    dob: "1978-10-28",
    job: "AI Developer",
    interests: ["Coding", "Movies"],
  },
};

describe("User DNA 30-field interconnection with Email/WhatsApp relationships, voice, and interests", () => {
  it("fills people.family, people.friends, communication.talk_style, hobbies, work.skills, and work.work_style from snapshot tables", () => {
    const baseEntries = dnaEntries(userDna(SAVED_PROFILE, undefined, EMPTY_DNA_SNAPSHOT));
    expect(knownCount(baseEntries)).toBe(6);

    const snapshot: DnaSnapshot = {
      ...EMPTY_DNA_SNAPSHOT,
      dna_relationships: [
        {
          contact_id: "c-wife",
          display_name: "Priya",
          relation: "wife",
          tier: "vip",
          channels: { whatsapp: "+5041111", email: "priya@example.com" },
          language: "en",
          tone_notes: "warm | media_sharing: allow",
          recent_context: [],
          may_book: true,
          reply_policy: "draft_always",
          owner_only: false,
          locked_by_owner: true,
          updated_at: "2026-12-04T07:00:00Z",
        },
        {
          contact_id: "c-friend",
          display_name: "Sam",
          relation: "close_friend",
          tier: "close",
          channels: { whatsapp: "+5042222" },
          language: "en",
          tone_notes: "",
          recent_context: [],
          may_book: false,
          reply_policy: "draft_always",
          owner_only: false,
          locked_by_owner: true,
          updated_at: "2026-12-04T07:05:00Z",
        },
        {
          contact_id: "c-biz",
          display_name: "Alex",
          relation: "business_partner",
          tier: "vip",
          channels: { gmail: "alex@acme.io" },
          language: "en",
          tone_notes: "media_sharing: deny",
          recent_context: [],
          may_book: false,
          reply_policy: "draft_always",
          owner_only: false,
          locked_by_owner: true,
          updated_at: "2026-12-04T07:10:00Z",
        },
      ],
      dna_platform_voice: [
        {
          platform: "whatsapp",
          avg_chars: 48,
          languages: ["en", "hi"],
          formality: 0.3,
          directness: 0.85,
          emoji_rate: 0.1,
          punctuation_style: "minimal",
          typical_openers: [],
          typical_topics: [],
          taboo_patterns: [],
          posting_windows_local: [],
          sample_utterances: [],
          observed_count: 14,
          locked_by_owner: false,
          updated_at: "2026-12-04T07:00:00Z",
        },
      ],
      dna_interests_holdings: [
        {
          id: "interest:ai-agents",
          kind: "topic",
          symbol: "",
          name: "AI Agents",
          status: "watching",
          watch_rules: { breaking_news_alerts: true },
          notify_channels: ["chat"],
          cooldown_minutes: 60,
          source: "assistant_chat",
          locked_by_owner: false,
          updated_at: "2026-12-04T07:00:00Z",
        },
      ],
      dna_learning_map: [
        {
          topic_id: "rust",
          domain: "Rust Systems",
          level: "advanced",
          goal: "",
          teaching_style: "concise",
          completed_milestones: [],
          struggle_points: [],
          locked_by_owner: false,
          updated_at: "2026-12-04T07:00:00Z",
        },
      ],
    };

    const entries = dnaEntries(userDna(SAVED_PROFILE, undefined, snapshot));
    expect(knownCount(entries)).toBe(12);

    const byId = new Map(entries.map((e) => [e.id, e]));
    expect(byId.get("family")?.value).toContain("Priya (Wife · whatsapp/email · media OK)");
    expect(byId.get("friends")?.value).toContain("Sam (Close Friend · whatsapp)");
    expect(byId.get("work_style")?.value).toContain("Alex (Business Partner · gmail · no media)");
    expect(byId.get("talk_style")?.value).toContain("direct");
    expect(byId.get("talk_style")?.value).toContain("whatsapp");
    expect(byId.get("hobbies")?.value).toContain("AI Agents");
    expect(byId.get("skills")?.value).toContain("Rust Systems (advanced)");
  });

  it("respects owner-locked dna_identity overrides and preserves tone_notes on media sharing updates", () => {
    const lockedSnapshot: DnaSnapshot = {
      ...EMPTY_DNA_SNAPSHOT,
      dna_identity: [
        {
          field_id: "people.family",
          group: "people",
          value: "Custom locked family list",
          confidence: 1,
          locked_by_owner: true,
          sources: [],
          created_at: "2026-12-04T07:00:00Z",
          updated_at: "2026-12-04T07:00:00Z",
        },
      ],
      dna_relationships: [
        {
          contact_id: "c-wife",
          display_name: "Priya",
          relation: "wife",
          tier: "vip",
          channels: { whatsapp: "+5041111" },
          language: "en",
          tone_notes: "",
          recent_context: [],
          may_book: false,
          reply_policy: "draft_always",
          owner_only: false,
          locked_by_owner: true,
          updated_at: "2026-12-04T07:00:00Z",
        },
      ],
    };
    const entries = dnaEntries(userDna(SAVED_PROFILE, undefined, lockedSnapshot));
    expect(entries.find((e) => e.id === "family")?.value).toBe("Custom locked family list");

    expect(readMediaSharingPolicy("warm | media_sharing: allow")).toBe("allow");
    expect(readMediaSharingPolicy("media_sharing: deny")).toBe("deny");
    expect(readMediaSharingPolicy("casual tone")).toBe("ask");
    expect(writeMediaSharingPolicy("warm | media_sharing: ask", "allow")).toBe("warm | media_sharing: allow");

    const withAlias = writeRelationshipAliases("warm | media_sharing: allow", "Marjorie, Queen");
    expect(readRelationshipAliases(withAlias)).toEqual(["Marjorie", "Queen"]);
    expect(readMediaSharingPolicy(withAlias)).toBe("allow");
    expect(stripStructuredRelationshipNotes(withAlias)).toBe("warm");
    expect(readRelationshipAliases(writeRelationshipAliases(withAlias, ""))).toEqual([]);
  });
});
