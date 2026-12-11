// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ComponentType } from "react";
import { ChartBreakoutSquare, Gauge, Share, Tags, Terminal, type IconComponent } from "../../../shared/ui/icons";
import { WatchmanInsightsPage } from "../../insights/ui/WatchmanInsightsPage";
import { GraphPage } from "./GraphPage";
import { OverviewPage } from "./OverviewPage";
import { ToolRecordsPage } from "./ToolRecordsPage";
import { TopicsPage } from "./TopicsPage";

export type MemoryPageId = "overview" | "insights" | "graph" | "topics" | "tool-records";

export interface MemoryPage {
  id: MemoryPageId;
  label: string;
  description?: string;
  icon: IconComponent;
  component: ComponentType;
}

/**
 * The Memory sub-menu, top to bottom. Each Incord dashboard page ported into
 * Watchman is one entry here plus its component. How Claude Code reaches
 * Incord (the mod or its hooks) is set in Settings › Providers instead.
 */
export const MEMORY_PAGES: readonly MemoryPage[] = [
  { id: "overview", label: "Overview", icon: Gauge, component: OverviewPage },
  {
    id: "insights",
    label: "Insights",
    description:
      "Continuous local telemetry across every engine · zero external server · zero code or prompts exported.",
    icon: ChartBreakoutSquare,
    component: WatchmanInsightsPage,
  },
  { id: "graph", label: "Graph", icon: Share, component: GraphPage },
  {
    id: "topics",
    label: "Topics",
    description:
      "What this project's memory is about. Every lesson, fact, handoff, run record, piece of code, session-record line and finding joins the topics it is about.",
    icon: Tags,
    component: TopicsPage,
  },
  { id: "tool-records", label: "Tool records", icon: Terminal, component: ToolRecordsPage },
];
