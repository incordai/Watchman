import type { ComponentType } from "react";
import { Gauge, Share, Terminal, type IconComponent } from "../../../shared/ui/icons";
import { GraphPage } from "./GraphPage";
import { OverviewPage } from "./OverviewPage";
import { ToolRecordsPage } from "./ToolRecordsPage";

export type MemoryPageId = "overview" | "graph" | "tool-records";

export interface MemoryPage {
  id: MemoryPageId;
  label: string;
  icon: IconComponent;
  component: ComponentType;
}

/**
 * The Memory sub-menu, top to bottom. Each Incord dashboard page ported into
 * Watchman is one entry here plus its component.
 */
export const MEMORY_PAGES: readonly MemoryPage[] = [
  { id: "overview", label: "Overview", icon: Gauge, component: OverviewPage },
  { id: "graph", label: "Graph", icon: Share, component: GraphPage },
  { id: "tool-records", label: "Tool records", icon: Terminal, component: ToolRecordsPage },
];
