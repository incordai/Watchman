// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  RELATIONSHIP_GROUPS,
  formatRelationLabel,
  isAssignedRelation,
  normalizeRelationValue,
  relationCategory,
  tierForRelation,
} from "./relationshipCatalog";

describe("relationshipCatalog", () => {
  it("groups family, friends, business, home & services, and other", () => {
    const ids = RELATIONSHIP_GROUPS.map((g) => g.id);
    expect(ids).toEqual(["family", "friends", "business", "services", "other"]);
    expect(relationCategory("wife")).toBe("family");
    expect(relationCategory("daughter")).toBe("family");
    expect(relationCategory("mother")).toBe("family");
    expect(relationCategory("aunt")).toBe("family");
    expect(relationCategory("father")).toBe("family");
    expect(relationCategory("friend")).toBe("friends");
    expect(relationCategory("business_partner")).toBe("business");
    expect(relationCategory("colleague")).toBe("business");
    expect(relationCategory("house_cleaner")).toBe("services");
    expect(relationCategory("driver")).toBe("services");
  });

  it("assigns vip/close/normal tiers and distinguishes assigned vs unassigned contacts", () => {
    expect(tierForRelation("wife")).toBe("vip");
    expect(tierForRelation("daughter")).toBe("vip");
    expect(tierForRelation("business_partner")).toBe("vip");
    expect(tierForRelation("colleague")).toBe("close");
    expect(tierForRelation("house_cleaner")).toBe("normal");

    expect(isAssignedRelation("contact")).toBe(false);
    expect(isAssignedRelation("")).toBe(false);
    expect(isAssignedRelation("mother")).toBe(true);
    expect(isAssignedRelation("house_cleaner")).toBe(true);

    expect(normalizeRelationValue("Mummy")).toBe("mother");
    expect(normalizeRelationValue("Cleaner")).toBe("house_cleaner");
    expect(formatRelationLabel("business_partner")).toBe("Business Partner");
    expect(formatRelationLabel("house_cleaner")).toBe("House Cleaner");
  });
});
