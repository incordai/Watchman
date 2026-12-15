// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type ComponentProps } from "react";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import { WindowControls } from "../../../app/shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import { Bot, Plus, Settings } from "../../../shared/ui/icons";
import { WorkBlob, type BlobColours, type WorkState } from "../../voice/ui/blob/WorkBlob";
import { StudioComingSoon } from "./StudioComingSoon";

type AgentCategory = "all" | "personal" | "pro";

interface ShowcaseAgent {
  id: string;
  name: string;
  role: string;
  category: Exclude<AgentCategory, "all">;
  tagline: string;
  statusLabel: string;
  workState: WorkState;
  colours: BlobColours;
  dotColor: string;
  capabilities: readonly string[];
  schedule: string;
}

const AGENTS_SHOWCASE: readonly ShowcaseAgent[] = [
  {
    id: "planner",
    name: "Planner",
    role: "Schedule & Focus",
    category: "personal",
    tagline: "Protects deep work, balances your calendar, and turns messy goals into daily action plans.",
    statusLabel: "Calendar Sync",
    workState: "thinking",
    colours: { c1: "#C7D2FE", c2: "#6366F1", c3: "#312E81", ac: "99, 102, 241" },
    dotColor: "#6366F1",
    capabilities: ["Calendar Defense", "Goal Roadmaps", "Morning Brief"],
    schedule: "Daily 7:00 AM",
  },
  {
    id: "trader",
    name: "Trader",
    role: "Markets & Crypto",
    category: "pro",
    tagline: "Monitors your DNA holdings (BTC, equities, gold & FX) with live RSI/MACD alerts and risk checks.",
    statusLabel: "24/7 Watch",
    workState: "running",
    colours: { c1: "#A7F3D0", c2: "#10B981", c3: "#064E3B", ac: "16, 185, 129" },
    dotColor: "#10B981",
    capabilities: ["Live Charts", "Macro Pulse", "Price Triggers"],
    schedule: "Real-Time",
  },
  {
    id: "marketer",
    name: "Marketer",
    role: "Growth & Social",
    category: "pro",
    tagline: "Drafts viral X threads, LinkedIn posts, and SEO opportunities in your exact DNA voice.",
    statusLabel: "Auto-Drafts",
    workState: "writing",
    colours: { c1: "#FED7AA", c2: "#D97757", c3: "#7C2D12", ac: "217, 119, 87" },
    dotColor: "#D97757",
    capabilities: ["X & LinkedIn", "SEO Audits", "Launch Hooks"],
    schedule: "Every 4h",
  },
  {
    id: "researcher",
    name: "Researcher",
    role: "Deep Intelligence",
    category: "pro",
    tagline: "Synthesizes multi-source news, SEC filings, arXiv papers, and travel/deal trackers locally.",
    statusLabel: "Multi-Source",
    workState: "thinking",
    colours: { c1: "#BAE6FD", c2: "#0EA5E9", c3: "#0C4A6E", ac: "14, 165, 233" },
    dotColor: "#0EA5E9",
    capabilities: ["SEC & Papers", "Deal Finder", "Zero-Hallucination"],
    schedule: "On Demand",
  },
  {
    id: "builder",
    name: "Builder",
    role: "Code & Shipping",
    category: "pro",
    tagline: "Triages GitHub issues, writes tests, watches CI pipelines, and ships clean PRs autonomously.",
    statusLabel: "CI Guardian",
    workState: "running",
    colours: { c1: "#FDE68A", c2: "#F59E0B", c3: "#78350F", ac: "245, 158, 11" },
    dotColor: "#F59E0B",
    capabilities: ["PR Reviews", "Auto-Tests", "Release Ops"],
    schedule: "Continuous",
  },
  {
    id: "wellness",
    name: "Wellness",
    role: "Health & Routine",
    category: "personal",
    tagline: "Tracks sleep hygiene, allergy-safe meal tips, travel prep, and screen breaks tailored to your DNA.",
    statusLabel: "DNA Aware",
    workState: "idle",
    colours: { c1: "#FBCFE8", c2: "#EC4899", c3: "#831843", ac: "236, 72, 153" },
    dotColor: "#EC4899",
    capabilities: ["Sleep Coach", "Allergy Safe", "Travel Prep"],
    schedule: "4× Daily",
  },
];

const AGENT_FALLING_WORDS = [
  "Coming Soon",
  "Planner",
  "Trader",
  "Marketer",
  "Custom Voice",
  "Watchman Agents",
  "DNA Memory",
  "24/7 Watchers",
  "Auto-Triggers",
  "Coming Soon",
  "Private Local",
  "Multi-Tool",
] as const;

type Props = {
  besideRail?: boolean;
  compactRail?: boolean;
  onClose: () => void;
  onToggleSidebar?: () => void;
  titleActions?: ComponentProps<typeof WorkspaceTitleActions>;
};

export function AgentsStudioView({
  besideRail = false,
  compactRail = false,
  onClose,
  onToggleSidebar,
  titleActions,
}: Props) {
  const [category, setCategory] = useState<AgentCategory>("all");
  const [selectedId, setSelectedId] = useState<string>("planner");
  const [comingSoon, setComingSoon] = useState<{ label: string; detail?: string } | null>(null);

  const visibleAgents =
    category === "all" ? AGENTS_SHOWCASE : AGENTS_SHOWCASE.filter((a) => a.category === category);
  const selectedAgent = AGENTS_SHOWCASE.find((a) => a.id === selectedId) ?? AGENTS_SHOWCASE[0]!;

  const triggerComingSoon = (label: string, detail?: string) => {
    setComingSoon({ label, detail });
  };

  return (
    <div
      role="region"
      aria-label="Agents"
      data-app-agents-studio
      className="flex min-h-0 min-w-0 flex-1 flex-col text-content"
    >
      {/* Top Window Header (single source of page title + settings) */}
      <div
        className="flex h-10 shrink-0 select-none items-center border-b border-stroke"
        data-tauri-drag-region="deep"
      >
        {IS_MAC && compactRail ? <div className="w-4 shrink-0" /> : null}
        {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
        {besideRail ? null : <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />}
        <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
          <span className="shrink-0 font-medium text-content/55">Agents</span>
          <span aria-hidden className="text-content/25">
            /
          </span>
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium text-content">
            <Bot className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
            <span className="truncate">{selectedAgent.name}</span>
          </span>
        </div>
        <button
          type="button"
          aria-label="Agents settings"
          title="Agents settings (Coming Soon)"
          onClick={() =>
            triggerComingSoon(
              "Agents Settings",
              "Configure default models, voice synthesis, memory permissions, and schedules — coming soon.",
            )
          }
          className="mr-1.5 grid size-7 shrink-0 place-items-center rounded-md text-content/55 transition-colors hover:bg-content/10 hover:text-content"
        >
          <Settings className="size-3.5" strokeWidth={1.75} />
        </button>
        {titleActions ? <WorkspaceTitleActions {...titleActions} /> : null}
        {IS_MAC ? null : <WindowControls />}
      </div>

      <div className="relative flex min-h-0 min-w-0 flex-1">
        {/* Left Sidebar — single Create Agent action + category filter + roster */}
        <aside
          aria-label="Agent roster"
          className="flex w-[232px] shrink-0 flex-col border-r border-stroke bg-content/[0.02] p-2.5"
        >
          <div
            role="tablist"
            aria-label="Agent categories"
            className="grid grid-cols-3 gap-0.5 rounded-lg bg-content/[0.05] p-0.5"
          >
            {(
              [
                { id: "all", label: "All" },
                { id: "personal", label: "Personal" },
                { id: "pro", label: "Pro" },
              ] as const
            ).map((tab) => {
              const active = category === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategory(tab.id)}
                  className={`inline-flex h-7 items-center justify-center rounded-md px-2 text-[12px] font-medium transition-colors ${
                    active
                      ? "bg-selection text-content"
                      : "text-content/55 hover:bg-content/5 hover:text-content"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            data-agents-create-btn
            onClick={() =>
              triggerComingSoon(
                "Create Custom Agent",
                "Build your own autonomous agent with a custom living blob, voice, tools, schedule, and private DNA memory — launching soon.",
              )
            }
            className="mt-2.5 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-accent/15 px-3 text-[12px] font-semibold text-accent transition-colors hover:bg-accent/25"
          >
            <Plus className="size-3.5" strokeWidth={2} />
            <span>Create Agent</span>
          </button>

          <div className="mt-3 flex-1 overflow-y-auto">
            <ul className="space-y-0.5">
              {visibleAgents.map((agent) => {
                const isSelected = agent.id === selectedId;
                return (
                  <li key={agent.id} className="group flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSelectedId(agent.id)}
                      className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                        isSelected
                          ? "bg-selection font-medium text-content"
                          : "text-content/75 hover:bg-content/6 hover:text-content"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-[3px]"
                        style={{ background: agent.dotColor }}
                      />
                      <span className="min-w-0 flex-1 truncate text-[12.5px]">{agent.name}</span>
                      <span className="truncate text-[10px] text-content/45">{agent.role.split(" ")[0]}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`${agent.name} settings`}
                      title={`${agent.name} settings (Coming Soon)`}
                      onClick={() =>
                        triggerComingSoon(
                          `${agent.name} Settings`,
                          `Configure ${agent.name}'s model, voice, memory scope, tools, and triggers — unlocking soon.`,
                        )
                      }
                      className="grid size-6 shrink-0 place-items-center rounded-md text-content/45 opacity-75 transition-colors hover:bg-content/10 hover:text-content hover:opacity-100"
                    >
                      <Settings className="size-3.5" strokeWidth={1.75} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>

        {/* Main Canvas — Base -> Single Card Level Only (No duplicate header, no footer bar, blob cleanly on top) */}
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto p-5">
            <div className="mx-auto grid max-w-5xl grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {visibleAgents.map((agent) => {
                const isSelected = agent.id === selectedId;
                return (
                  <article
                    key={agent.id}
                    data-agent-showcase-card={agent.id}
                    onClick={() => {
                      setSelectedId(agent.id);
                      triggerComingSoon(
                        `${agent.name} Agent`,
                        `${agent.name} (${agent.role}) is being polished for live launch with voice mode, DNA memory, and ${agent.schedule.toLowerCase()} triggers.`,
                      );
                    }}
                    className={`group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border p-4 transition-colors duration-200 ${
                      isSelected
                        ? "border-accent/45 bg-content/[0.05]"
                        : "border-content/10 bg-content/[0.03] hover:border-content/20 hover:bg-content/[0.05]"
                    }`}
                  >
                    {/* Dedicated top blob stage — strictly clipped above text so it NEVER overlaps headings */}
                    <div className="relative flex h-[108px] w-full items-center justify-center overflow-hidden">
                      <WorkBlob
                        state={agent.workState}
                        status={agent.role}
                        size={84}
                        readout={false}
                        steady
                        track
                        colours={agent.colours}
                        clip
                      />
                      <button
                        type="button"
                        data-agent-card-settings={agent.id}
                        aria-label={`Configure ${agent.name}`}
                        title="Agent settings (Coming Soon)"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedId(agent.id);
                          triggerComingSoon(
                            `${agent.name} Settings`,
                            `Customize ${agent.name}'s personality, connected accounts, voice, and guardrails — coming soon.`,
                          );
                        }}
                        className="absolute top-0 right-0 grid size-7 place-items-center rounded-md text-content/50 transition-colors hover:bg-content/10 hover:text-content"
                      >
                        <Settings className="size-3.5" strokeWidth={1.75} />
                      </button>
                    </div>

                    {/* Clean Identity & Tagline below blob */}
                    <div className="mt-2 flex flex-1 flex-col">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-[15px] font-semibold tracking-tight text-content">
                          {agent.name}
                        </h2>
                        <span
                          className="rounded-md px-2 py-0.5 text-[10px] font-medium"
                          style={{
                            background: `rgba(${agent.colours.ac}, 0.14)`,
                            color: agent.colours.c1,
                          }}
                        >
                          {agent.statusLabel}
                        </span>
                      </div>
                      <div className="text-[11px] font-medium text-content/50">{agent.role}</div>
                      <p className="mt-2 flex-1 text-[12px] leading-relaxed text-content/65">
                        {agent.tagline}
                      </p>

                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {agent.capabilities.map((cap) => (
                          <span
                            key={cap}
                            className="rounded-md bg-content/[0.06] px-2 py-0.5 text-[10px] text-content/70"
                          >
                            {cap}
                          </span>
                        ))}
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-content/10 pt-2.5 text-[11px]">
                        <span className="text-content/45">{agent.schedule}</span>
                        <span className="font-semibold text-accent group-hover:underline">
                          Launch →
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>

          {comingSoon ? (
            <StudioComingSoon
              badge="Agents Studio Preview"
              featureLabel={comingSoon.label}
              description={comingSoon.detail}
              words={AGENT_FALLING_WORDS}
              onDismiss={() => setComingSoon(null)}
            />
          ) : null}
        </main>
      </div>
    </div>
  );
}
