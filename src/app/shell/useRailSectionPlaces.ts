// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useMemo, useRef, useState, type PointerEvent } from "react";
import { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import type { RailSectionPlace } from "./RailSection";
import {
  loadRailSectionOrder,
  RAIL_SECTIONS,
  saveRailSectionOrder,
  shownRailSections,
  withMovedSections,
  type RailSectionId,
} from "./railSections";

/**
 * Where each of the rail's three sections sits and how it is dragged there
 * (the owner, 2026-10-29): in the order the owner last dragged them to, the
 * empty ones last. A section is moved by its header (`RailSection.tsx`
 * RailSectionHeader) through the rail's own drag (`useAnimatedReorder`, as
 * its project groups are); an empty one stays last and is not moved.
 *
 * Used by `ProjectRail.tsx`, which places Projects and hands Agents and
 * Companies theirs (`features/spaces/ui/SpacesRailSections.tsx`). The order is
 * kept by `railSections.ts`.
 */
export function useRailSectionPlaces(empty: Readonly<Record<RailSectionId, boolean>>): Record<RailSectionId, RailSectionPlace> {
  const [order, setOrder] = useState(loadRailSectionOrder);
  const orderRef = useRef(order);
  orderRef.current = order;
  const { projects, agents, companies } = empty;
  const emptySet = useMemo(
    () => new Set(RAIL_SECTIONS.filter((id) => ({ projects, agents, companies })[id])),
    [projects, agents, companies],
  );
  const shown = useMemo(() => shownRailSections(order, emptySet), [order, emptySet]);
  const movable = useMemo(() => shown.filter((id) => !emptySet.has(id)), [shown, emptySet]);
  const sortable = useAnimatedReorder(
    movable,
    (moved) => {
      const next = withMovedSections(orderRef.current, moved);
      saveRailSectionOrder(next);
      setOrder(next);
    },
    "y",
  );
  const { setItemRef, onItemPointerDown } = sortable;
  return useMemo(() => {
    const place = (id: RailSectionId): RailSectionPlace => {
      const canMove = movable.length > 1 && movable.includes(id);
      return {
        order: shown.indexOf(id),
        setRef: canMove ? (el: HTMLElement | null) => setItemRef(id, el) : undefined,
        onGrab: canMove ? (event: PointerEvent<HTMLElement>) => onItemPointerDown(id, event) : undefined,
      };
    };
    return { projects: place("projects"), agents: place("agents"), companies: place("companies") };
  }, [shown, movable, setItemRef, onItemPointerDown]);
}
