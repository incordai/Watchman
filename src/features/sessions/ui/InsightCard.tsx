// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import { AiIdea } from "../../../shared/ui/icons";

/**
 * An agent's insight aside (`insightBlocks.ts`) as a card. It is "open" until
 * its closing ruler arrives, and `filling` while an open card's reply is
 * still streaming in.
 */
export function InsightCard({
  closed,
  filling,
  children,
}: {
  closed: boolean;
  filling: boolean;
  children: ReactNode;
}) {
  return (
    <aside
      className="insight-card"
      aria-label="Insight"
      data-insight={closed ? "closed" : "open"}
      data-filling={!closed && filling ? "" : undefined}
    >
      <div className="insight-card-header" aria-hidden="true">
        <AiIdea className="insight-card-icon" />
        <span>Insight</span>
      </div>
      <div className="insight-card-body">{children}</div>
    </aside>
  );
}
