// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { PrivateText } from "../../../shared/ui/PrivateText";
import { fetchDnaSnapshot, patchDnaEntry, putDnaEntry, type DnaRelationship } from "../../dna/model/dnaEngine";
import {
  RELATIONSHIP_GROUPS,
  formatRelationLabel,
  isAssignedRelation,
  normalizeRelationValue,
  relationCategory,
  tierForRelation,
  type RelationshipCategoryId,
} from "../../dna/model/relationshipCatalog";
import { InfoTooltip } from "../../settings/ui/settingsControls";

const PROFILE_GROUP_ORDER: readonly { id: RelationshipCategoryId; label: string }[] = [
  { id: "family", label: "Family" },
  { id: "friends", label: "Friends & Personal" },
  { id: "business", label: "Business & Work" },
  { id: "services", label: "Home & Services" },
  { id: "other", label: "Other" },
];

/**
 * Displays the owner's categorized contacts (Family, Friends, Business, Home & Services)
 * directly inside Settings › Profile so the AI and owner see key people at a glance —
 * unassigned generic contacts stay in Settings › DNA until tagged.
 */
export function ProfilePeopleCard() {
  const [people, setPeople] = useState<DnaRelationship[]>([]);
  const [totalContacts, setTotalContacts] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetchDnaSnapshot();
    if (res.ok) {
      const all = res.data.snapshot.dna_relationships ?? [];
      setTotalContacts(all.length);
      setPeople(all.filter((r: DnaRelationship) => isAssignedRelation(r.relation)));
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRelationChange(rel: DnaRelationship, nextRelation: string) {
    setBusyId(rel.contact_id);
    const nextTier = tierForRelation(nextRelation);
    const res = await patchDnaEntry("dna_relationships", rel.contact_id, {
      relation: nextRelation,
      tier: nextTier,
      locked_by_owner: true,
    });
    if (res.ok) {
      const updated = people.map((p) =>
        p.contact_id === rel.contact_id ? { ...p, relation: nextRelation, tier: nextTier } : p,
      );
      const family = updated
        .filter((r) => isAssignedRelation(r.relation) && relationCategory(r.relation) === "family")
        .map((r) => `${r.display_name} (${formatRelationLabel(r.relation)})`);
      const friends = updated
        .filter((r) => isAssignedRelation(r.relation) && relationCategory(r.relation) === "friends")
        .map((r) => `${r.display_name} (${formatRelationLabel(r.relation)})`);
      const now = new Date().toISOString();
      await Promise.all([
        family.length
          ? putDnaEntry("dna_identity", "people.family", {
              group: "people",
              value: family.join(", "),
              confidence: 0.95,
              locked_by_owner: false,
              sources: [{ kind: "relationships", ref: "watchman/profile/people", at: now }],
            })
          : Promise.resolve(null),
        friends.length
          ? putDnaEntry("dna_identity", "people.friends", {
              group: "people",
              value: friends.join(", "),
              confidence: 0.95,
              locked_by_owner: false,
              sources: [{ kind: "relationships", ref: "watchman/profile/people", at: now }],
            })
          : Promise.resolve(null),
      ]).catch(() => undefined);
      await load();
    }
    setBusyId(null);
  }

  if (!loaded) return null;

  const grouped = PROFILE_GROUP_ORDER.map((group) => ({
    ...group,
    items: people.filter((p) => relationCategory(p.relation) === group.id),
  })).filter((g) => g.items.length > 0);

  return (
    <div data-profile-people className="mt-5">
      <div className="flex items-center gap-1.5 pb-2">
        <h3 className="text-[13px] font-semibold text-content">Key people</h3>
        <InfoTooltip text="People you tagged with a specific relationship (Family, Friends, Business, Home & Services) in Settings › DNA appear here and guide how your assistant drafts replies and prioritizes messages." />
        <span className="ml-auto text-[11px] text-content/45">
          {people.length} tagged{totalContacts > people.length ? ` of ${totalContacts} contacts` : ""}
        </span>
      </div>
      <div className="rounded-md border border-content/10 bg-content/3 p-3.5">
        {grouped.length === 0 ? (
          <p className="text-[12px] leading-relaxed text-content/55">
            No contacts have a specific relationship assigned yet. Open{" "}
            <span className="font-medium text-content/80">Settings › DNA › Relationships</span> to tag your family
            (wife, daughter, mother, father, aunt…), friends, business partners/colleagues, and home service contacts
            (cleaner, driver, doctor…) — tagged people automatically show up here.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {grouped.map((group) => (
              <div key={group.id}>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-content/45">
                  {group.label}
                </div>
                <ul className="divide-y divide-stroke/60 rounded-md border border-content/8 bg-content/[0.02]">
                  {group.items.map((person) => {
                    const normVal = normalizeRelationValue(person.relation);
                    return (
                      <li
                        key={person.contact_id}
                        data-profile-person-row={person.contact_id}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[12px]"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="font-medium text-content">
                            <PrivateText value={person.display_name} label="contact name" showEye />
                          </span>
                          <span className="ml-2 rounded bg-accent/12 px-1.5 py-0.5 text-[10.5px] font-medium text-accent">
                            {formatRelationLabel(person.relation)}
                          </span>
                        </div>
                        <select
                          aria-label={`Relationship for ${person.display_name}`}
                          value={normVal}
                          disabled={busyId === person.contact_id}
                          onChange={(e) => void handleRelationChange(person, e.target.value)}
                          className="rounded border border-content/15 bg-panel px-2 py-0.5 text-[11px] text-content focus:border-accent focus:outline-none disabled:opacity-50"
                        >
                          {RELATIONSHIP_GROUPS.map((g) => (
                            <optgroup key={g.id} label={g.label}>
                              {g.options.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
