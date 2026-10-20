import type { ComponentType } from "react";
import { Gauge, Plug, Share, Tags, Terminal, type IconComponent } from "../../../shared/ui/icons";
import { ClaudeModPage } from "./ClaudeModPage";
import { GraphPage } from "./GraphPage";
import { OverviewPage } from "./OverviewPage";
import { ToolRecordsPage } from "./ToolRecordsPage";
import { TopicsPage } from "./TopicsPage";

export type MemoryPageId = "overview" | "graph" | "topics" | "tool-records" | "claude-mod";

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
  { id: "topics", label: "Topics", icon: Tags, component: TopicsPage },
  { id: "tool-records", label: "Tool records", icon: Terminal, component: ToolRecordsPage },
  { id: "claude-mod", label: "Claude Code", icon: Plug, component: ClaudeModPage },
];
