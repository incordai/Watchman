// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type ComponentProps } from "react";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import { WindowControls } from "../../../app/shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import {
  Building,
  Check,
  CornerDownRight,
  MessageSquare,
  Plus,
  Settings,
  Sparkles,
  User,
  Zap,
} from "../../../shared/ui/icons";
import { WorkBlob, type BlobColours, type WorkState } from "../../voice/ui/blob/WorkBlob";
import { StudioComingSoon } from "./StudioComingSoon";

type CompanyTab = "boardroom" | "departments" | "reports";

interface DepartmentDef {
  id: string;
  name: string;
  leadBot: string;
  mission: string;
  badge: string;
  workState: WorkState;
  colours: BlobColours;
  dotColor: string;
  kpiLabel: string;
  kpiValue: string;
}

const DEPARTMENTS: readonly DepartmentDef[] = [
  {
    id: "finance",
    name: "Finance",
    leadBot: "CFO Bot",
    mission: "Daily P&L, cash runway, invoice triage, burn tracking & anomaly alerts.",
    badge: "+11.4% WoW",
    workState: "running",
    colours: { c1: "#A7F3D0", c2: "#10B981", c3: "#064E3B", ac: "16, 185, 129" },
    dotColor: "#10B981",
    kpiLabel: "Today Net",
    kpiValue: "+$14,820",
  },
  {
    id: "marketing",
    name: "Marketing",
    leadBot: "CMO Bot",
    mission: "Ready-to-post X threads, LinkedIn launches, SEO briefs & growth campaigns.",
    badge: "3 Drafts Ready",
    workState: "writing",
    colours: { c1: "#FED7AA", c2: "#D97757", c3: "#7C2D12", ac: "217, 119, 87" },
    dotColor: "#D97757",
    kpiLabel: "Queue Score",
    kpiValue: "94 / 100",
  },
  {
    id: "hr",
    name: "HR & People",
    leadBot: "People Bot",
    mission: "Candidate screening, interview scheduling, onboarding flows & team pulse.",
    badge: "4 Top Matches",
    workState: "thinking",
    colours: { c1: "#DDD6FE", c2: "#8B5CF6", c3: "#4C1D95", ac: "139, 92, 246" },
    dotColor: "#8B5CF6",
    kpiLabel: "Shortlisted",
    kpiValue: "4 / 14",
  },
  {
    id: "ops",
    name: "Engineering & Ops",
    leadBot: "Ops Bot",
    mission: "Uptime SLA, cloud spend optimization, CI health & release checklists.",
    badge: "99.98% SLA",
    workState: "running",
    colours: { c1: "#BAE6FD", c2: "#0EA5E9", c3: "#0C4A6E", ac: "14, 165, 233" },
    dotColor: "#0EA5E9",
    kpiLabel: "Savings Found",
    kpiValue: "$410 / mo",
  },
  {
    id: "sales",
    name: "Sales & Growth",
    leadBot: "CRO Bot",
    mission: "Inbound lead scoring, follow-up drafts, demo prep & pipeline velocity.",
    badge: "6 Warm Leads",
    workState: "idle",
    colours: { c1: "#FDE68A", c2: "#F59E0B", c3: "#78350F", ac: "245, 158, 11" },
    dotColor: "#F59E0B",
    kpiLabel: "Pipeline",
    kpiValue: "$86,400",
  },
];

interface BoardroomMessage {
  id: string;
  deptId: string;
  sender: string;
  deptName: string;
  time: string;
  text: string;
  tag: string;
}

const BOARDROOM_FEED: readonly BoardroomMessage[] = [
  {
    id: "m1",
    deptId: "finance",
    sender: "CFO Bot",
    deptName: "Finance",
    time: "09:12",
    tag: "Daily Report",
    text: "Daily P&L closed at +$14,820 net (+11.4% WoW). Revenue hit $18,450 vs $3,630 spend. Cloud GPU spend ticked up 8% — flagging @Ops.",
  },
  {
    id: "m2",
    deptId: "ops",
    sender: "Ops Bot",
    deptName: "Engineering & Ops",
    time: "09:13",
    tag: "Cost Fix",
    text: "Saw that immediately — 2 staging GPU boxes stayed warm overnight. Auto-idle rule is drafted; saves ~$410/mo once approved.",
  },
  {
    id: "m3",
    deptId: "marketing",
    sender: "CMO Bot",
    deptName: "Marketing",
    time: "09:15",
    tag: "Content Queue",
    text: "Launch X thread + LinkedIn breakdown + visual carousel are queued for 10:00 AM. Waiting on @Finance to confirm 20% launch promo cap.",
  },
  {
    id: "m4",
    deptId: "hr",
    sender: "People Bot",
    deptName: "HR & People",
    time: "09:18",
    tag: "Hiring Pulse",
    text: "Screened 14 Senior Rust applicants — 4 scored above 90%. Pre-matched 3 interview slots with the founder's free calendar blocks.",
  },
];

const MARKETING_POSTS = [
  {
    id: "p1",
    channel: "X Thread",
    time: "Today · 10:00 AM",
    score: "94% Hook",
    title: "Why local-first AI memory beats cloud wrappers by 6× on latency & cost",
    preview: "6-part launch thread with live benchmark chart + short demo clip ready to publish.",
  },
  {
    id: "p2",
    channel: "LinkedIn",
    time: "Today · 2:30 PM",
    score: "89% Reach",
    title: "How our autonomous boardroom caught $410/mo in idle GPU waste before morning coffee",
    preview: "Founder story format with clean ROI breakdown and architecture graphic.",
  },
  {
    id: "p3",
    channel: "Newsletter",
    time: "Thu · 9:00 AM",
    score: "Draft Ready",
    title: "Weekly Product Pulse: Multi-Agent Boardrooms & Zero-Knowledge DNA",
    preview: "Personalized digest compiled directly from shipped PRs and user feedback.",
  },
] as const;

const COMPANY_FALLING_WORDS = [
  "Coming Soon",
  "Boardroom Chat",
  "Finance CFO",
  "Marketing CMO",
  "HR & Hiring",
  "AI Company OS",
  "Daily P&L",
  "Shared Memory",
  "Auto-Posts",
  "Coming Soon",
  "Multi-Agent",
  "Approvals",
] as const;

type Props = {
  besideRail?: boolean;
  compactRail?: boolean;
  onClose: () => void;
  onToggleSidebar?: () => void;
  titleActions?: ComponentProps<typeof WorkspaceTitleActions>;
};

export function CompanyStudioView({
  besideRail = false,
  compactRail = false,
  onClose,
  onToggleSidebar,
  titleActions,
}: Props) {
  const [activeTab, setActiveTab] = useState<CompanyTab>("boardroom");
  const [activeDeptId, setActiveDeptId] = useState<string>("all");
  const [boardDraft, setBoardDraft] = useState("");
  const [comingSoon, setComingSoon] = useState<{ label: string; detail?: string } | null>(null);

  const triggerComingSoon = (label: string, detail?: string) => {
    setComingSoon({ label, detail });
  };

  const deptById = (id: string) => DEPARTMENTS.find((d) => d.id === id) ?? DEPARTMENTS[0]!;
  const activeDept = activeDeptId === "all" ? null : deptById(activeDeptId);

  return (
    <div
      role="region"
      aria-label="Company"
      data-app-company-studio
      className="flex min-h-0 min-w-0 flex-1 flex-col text-content"
    >
      {/* Top Window Header (matches DesignView) */}
      <div
        className="flex h-10 shrink-0 select-none items-center border-b border-stroke"
        data-tauri-drag-region="deep"
      >
        {IS_MAC && compactRail ? <div className="w-4 shrink-0" /> : null}
        {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
        {besideRail ? null : <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />}
        <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
          <span className="shrink-0 font-medium text-content/55">Company</span>
          <span aria-hidden className="text-content/25">
            /
          </span>
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium text-content">
            <Building className="size-3.5 shrink-0 text-accent" aria-hidden="true" />
            <span className="truncate">{activeDept ? activeDept.name : "Executive Boardroom"}</span>
          </span>
        </div>
        {titleActions ? <WorkspaceTitleActions {...titleActions} /> : null}
        {IS_MAC ? null : <WindowControls />}
      </div>

      <div className="relative flex min-h-0 min-w-0 flex-1">
        {/* Left Studio Sidebar */}
        <aside
          aria-label="Company departments"
          className="flex w-[248px] shrink-0 flex-col border-r border-stroke bg-content/[0.02] p-2.5"
        >
          {/* Top Tabs */}
          <div
            role="tablist"
            aria-label="Company views"
            className="grid grid-cols-3 gap-0.5 rounded-lg border border-content/10 bg-content/4 p-0.5"
          >
            {(
              [
                { id: "boardroom", label: "Board" },
                { id: "departments", label: "Depts" },
                { id: "reports", label: "Reports" },
              ] as const
            ).map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex h-7 items-center justify-center rounded-md px-1.5 text-[12px] font-medium transition-colors ${
                    selected
                      ? "bg-selection text-content shadow-xs"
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
            data-company-create-btn
            onClick={() =>
              triggerComingSoon(
                "Create AI Company",
                "Spin up a dedicated company workspace with shared boardroom memory, finance/marketing/HR bots, and role permissions — coming soon.",
              )
            }
            className="mt-2.5 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-accent/35 bg-accent/12 px-3 text-[12px] font-semibold text-accent transition-colors hover:bg-accent/20"
          >
            <Plus className="size-3.5" strokeWidth={2} />
            <span>New Company</span>
          </button>

          {/* Shared Boardroom Channel */}
          <div className="mt-3">
            <div className="px-2 pb-1 text-[10.5px] font-semibold tracking-wider text-content/45 uppercase">
              Shared Space
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveDeptId("all");
                setActiveTab("boardroom");
              }}
              className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] transition-colors ${
                activeDeptId === "all" && activeTab === "boardroom"
                  ? "bg-selection font-medium text-content"
                  : "text-content/75 hover:bg-content/6 hover:text-content"
              }`}
            >
              <MessageSquare className="size-3.5 shrink-0 text-accent" strokeWidth={1.75} />
              <span className="min-w-0 flex-1 truncate">All-Hands Boardroom</span>
              <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                5 bots
              </span>
            </button>
          </div>

          {/* Departments List with Color Blobs & Settings gear */}
          <div className="mt-3 flex-1 overflow-y-auto">
            <div className="flex items-center justify-between px-2 pb-1">
              <span className="text-[10.5px] font-semibold tracking-wider text-content/45 uppercase">
                Departments
              </span>
              <button
                type="button"
                aria-label="Add department"
                title="Add department (Coming Soon)"
                onClick={() =>
                  triggerComingSoon(
                    "Add Department",
                    "Create custom departments like Legal, Support, or Design with their own specialist bot — coming soon.",
                  )
                }
                className="grid size-5 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content"
              >
                <Plus className="size-3" />
              </button>
            </div>
            <ul className="space-y-0.5">
              {DEPARTMENTS.map((dept) => {
                const selected = activeDeptId === dept.id;
                return (
                  <li key={dept.id} className="group flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveDeptId(dept.id);
                        setActiveTab("departments");
                      }}
                      className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                        selected
                          ? "bg-selection font-medium text-content"
                          : "text-content/75 hover:bg-content/6 hover:text-content"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="size-2.5 shrink-0 rounded-full"
                        style={{
                          background: dept.dotColor,
                          boxShadow: `0 0 8px rgba(${dept.colours.ac}, 0.65)`,
                        }}
                      />
                      <span className="min-w-0 flex-1 truncate text-[12.5px]">{dept.name}</span>
                      <span className="truncate text-[10px] text-content/45">{dept.kpiValue}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`${dept.name} settings`}
                      title={`${dept.name} settings (Coming Soon)`}
                      onClick={() =>
                        triggerComingSoon(
                          `${dept.name} Settings`,
                          `Configure ${dept.leadBot}'s approval limits, connected Stripe/bank/CRM accounts, and reporting cadence — coming soon.`,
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

          <div className="mt-2 rounded-xl border border-content/10 bg-content/[0.03] p-2.5 text-[11px] leading-relaxed text-content/60">
            <div className="flex items-center gap-1.5 font-semibold text-content/85">
              <Sparkles className="size-3.5 text-accent" />
              <span>Shared Boardroom Brain</span>
            </div>
            <p className="mt-1">
              Every department bot sees the same boardroom thread so Finance, Marketing, HR &amp; Ops stay aligned automatically.
            </p>
          </div>
        </aside>

        {/* Main Company Stage */}
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto px-6 py-5">
            <div className="mx-auto max-w-6xl space-y-5">
              {/* Connected Department Blobs Roster Strip */}
              <section
                aria-label="Department bots"
                className="rounded-2xl border border-content/10 bg-content/[0.03] p-4"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-[10px] font-semibold tracking-wider text-accent uppercase">
                      <Sparkles className="size-3" />
                      <span>AI Company HQ · Preview</span>
                    </div>
                    <h1 className="mt-1 text-[18px] font-semibold tracking-tight text-content">
                      Connected Departments &amp; Shared Boardroom
                    </h1>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      triggerComingSoon(
                        "Company Settings",
                        "Set global spending limits, approval rules, and shared connectors across every department — coming soon.",
                      )
                    }
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-content/15 bg-content/[0.04] px-3 text-[12px] font-medium text-content/80 hover:bg-content/10"
                  >
                    <Settings className="size-3.5" />
                    <span>Company Controls</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                  {DEPARTMENTS.map((dept) => (
                    <div
                      key={dept.id}
                      data-company-dept-blob={dept.id}
                      onClick={() =>
                        triggerComingSoon(
                          `${dept.name} (${dept.leadBot})`,
                          `${dept.mission} Interactive department workspaces are coming soon.`,
                        )
                      }
                      className="group relative flex cursor-pointer flex-col items-center rounded-xl border border-content/10 bg-content/[0.03] p-3 text-center transition-all hover:border-accent/40 hover:bg-content/[0.06]"
                    >
                      <button
                        type="button"
                        aria-label={`${dept.leadBot} settings`}
                        title="Settings (Coming Soon)"
                        onClick={(e) => {
                          e.stopPropagation();
                          triggerComingSoon(
                            `${dept.leadBot} Settings`,
                            `Configure permissions, connectors, and daily schedules for ${dept.leadBot} — coming soon.`,
                          );
                        }}
                        className="absolute top-2 right-2 grid size-6 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content"
                      >
                        <Settings className="size-3" />
                      </button>
                      <WorkBlob
                        state={dept.workState}
                        status={dept.leadBot}
                        size={56}
                        readout={false}
                        steady
                        calm
                        colours={dept.colours}
                        clip={false}
                      />
                      <div className="mt-1.5 text-[12.5px] font-semibold text-content">{dept.name}</div>
                      <div className="text-[10.5px] text-content/50">{dept.leadBot}</div>
                      <span
                        className="mt-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium"
                        style={{
                          background: `rgba(${dept.colours.ac}, 0.14)`,
                          color: dept.colours.c1,
                        }}
                      >
                        {dept.badge}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              {/* Main 2-Column Interactive Preview: Shared Group Boardroom + Live Department Widgets */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Left / Main: Shared Boardroom Group Chat */}
                <section
                  aria-label="Shared Boardroom Group Chat"
                  data-company-boardroom
                  className="flex flex-col rounded-2xl border border-content/10 bg-content/[0.03] lg:col-span-7"
                >
                  <div className="flex items-center justify-between border-b border-content/10 px-4 py-3">
                    <div className="flex items-center gap-2">
                      <MessageSquare className="size-4 text-accent" />
                      <div>
                        <h2 className="text-[13.5px] font-semibold text-content">
                          Shared Boardroom Group Chat
                        </h2>
                        <p className="text-[11px] text-content/50">
                          All 5 department agents talk here together — every bot sees every decision in real time.
                        </p>
                      </div>
                    </div>
                    <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                      Live Sync Preview
                    </span>
                  </div>

                  <div className="flex flex-1 flex-col gap-3 p-4">
                    {BOARDROOM_FEED.map((msg) => {
                      const dept = deptById(msg.deptId);
                      return (
                        <div
                          key={msg.id}
                          onClick={() =>
                            triggerComingSoon(
                              `Boardroom Thread · ${msg.sender}`,
                              "Live multi-agent group chat where you can jump in, @mention any department, and approve actions in one tap — coming soon.",
                            )
                          }
                          className="cursor-pointer rounded-xl border border-content/10 bg-content/[0.03] p-3 transition-colors hover:border-content/20 hover:bg-content/[0.05]"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <div className="flex items-center gap-2">
                              <span
                                className="size-2.5 rounded-full"
                                style={{
                                  background: dept.dotColor,
                                  boxShadow: `0 0 6px rgba(${dept.colours.ac}, 0.7)`,
                                }}
                              />
                              <span className="font-semibold text-content">{msg.sender}</span>
                              <span className="text-content/45">· {msg.deptName}</span>
                              <span
                                className="rounded px-1.5 py-0.5 text-[9.5px] font-medium"
                                style={{
                                  background: `rgba(${dept.colours.ac}, 0.14)`,
                                  color: dept.colours.c1,
                                }}
                              >
                                {msg.tag}
                              </span>
                            </div>
                            <span className="font-mono text-[10px] text-content/40">{msg.time}</span>
                          </div>
                          <p className="mt-1.5 text-[12px] leading-relaxed text-content/80">{msg.text}</p>
                        </div>
                      );
                    })}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      triggerComingSoon(
                        "Boardroom Group Chat",
                        "Drop a directive to @All, @Finance, @Marketing, or @HR and watch every department coordinate live — coming soon.",
                      );
                    }}
                    className="border-t border-content/10 p-3"
                  >
                    <div className="flex items-center gap-2 rounded-xl border border-content/15 bg-content/[0.04] px-3 py-1.5">
                      <input
                        type="text"
                        value={boardDraft}
                        onChange={(e) => setBoardDraft(e.target.value)}
                        placeholder="Message the Boardroom (@All, @Finance, @Marketing, @HR)…"
                        aria-label="Message the Boardroom"
                        className="min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/40"
                      />
                      <button
                        type="submit"
                        className="inline-flex h-7 items-center gap-1 rounded-lg bg-accent px-2.5 text-[11.5px] font-semibold text-white hover:opacity-90"
                      >
                        <CornerDownRight className="size-3" />
                        <span>Send</span>
                      </button>
                    </div>
                  </form>
                </section>

                {/* Right Column: Engaging Daily Department Preview Widgets */}
                <div className="flex flex-col gap-4 lg:col-span-5">
                  {/* 1. Finance Daily Report Card */}
                  <section
                    aria-label="Daily Financial Report"
                    data-company-finance-widget
                    className="rounded-2xl border border-content/10 bg-content/[0.03] p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="size-2.5 rounded-full bg-emerald-500" />
                        <h3 className="text-[13px] font-semibold text-content">
                          Finance · Daily Report
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          triggerComingSoon(
                            "Daily Financial Report",
                            "Automated Stripe, bank, invoice, and runway reports generated daily by CFO Bot — coming soon.",
                          )
                        }
                        className="text-[11px] font-medium text-accent hover:underline"
                      >
                        Full P&amp;L →
                      </button>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2">
                      <div className="rounded-lg border border-content/10 bg-content/[0.03] p-2">
                        <div className="text-[10px] text-content/50">Revenue</div>
                        <div className="mt-0.5 font-mono text-[13.5px] font-semibold text-content">
                          $18,450
                        </div>
                      </div>
                      <div className="rounded-lg border border-content/10 bg-content/[0.03] p-2">
                        <div className="text-[10px] text-content/50">Spend</div>
                        <div className="mt-0.5 font-mono text-[13.5px] font-semibold text-content/80">
                          $3,630
                        </div>
                      </div>
                      <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.08] p-2">
                        <div className="text-[10px] text-emerald-400">Net Today</div>
                        <div className="mt-0.5 font-mono text-[13.5px] font-semibold text-emerald-400">
                          +$14,820
                        </div>
                      </div>
                    </div>

                    {/* Mini 7-day cashflow spark bars */}
                    <div className="mt-3 flex h-11 items-end gap-1.5 px-1" aria-hidden="true">
                      {[42, 55, 48, 66, 74, 82, 95].map((h, i) => (
                        <div
                          key={i}
                          className="flex-1 rounded-t-sm"
                          style={{
                            height: `${h}%`,
                            background: i === 6 ? "#10B981" : "rgba(16, 185, 129, 0.32)",
                          }}
                        />
                      ))}
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[10.5px] text-content/50">
                      <span>Runway: 18.4 months · 2 invoices awaiting approval</span>
                      <button
                        type="button"
                        onClick={() =>
                          triggerComingSoon(
                            "Approve Invoices",
                            "Review and approve vendor payouts with built-in anomaly checks — coming soon.",
                          )
                        }
                        className="rounded-md bg-content/10 px-2 py-0.5 font-medium text-content hover:bg-content/15"
                      >
                        Review
                      </button>
                    </div>
                  </section>

                  {/* 2. Marketing Ready-to-Post Content Queue */}
                  <section
                    aria-label="Marketing Content Queue"
                    data-company-marketing-widget
                    className="rounded-2xl border border-content/10 bg-content/[0.03] p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="size-2.5 rounded-full bg-accent" />
                        <h3 className="text-[13px] font-semibold text-content">
                          Marketing · Ready to Post
                        </h3>
                      </div>
                      <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent">
                        3 Drafts
                      </span>
                    </div>

                    <div className="mt-2.5 space-y-2">
                      {MARKETING_POSTS.map((post) => (
                        <div
                          key={post.id}
                          onClick={() =>
                            triggerComingSoon(
                              `Publish ${post.channel}`,
                              `One-click approve & schedule "${post.title}" across your connected socials — coming soon.`,
                            )
                          }
                          className="cursor-pointer rounded-xl border border-content/10 bg-content/[0.03] p-2.5 transition-colors hover:border-accent/35 hover:bg-content/[0.06]"
                        >
                          <div className="flex items-center justify-between gap-2 text-[10px]">
                            <span className="font-semibold text-accent">{post.channel}</span>
                            <span className="text-content/45">{post.time}</span>
                            <span className="rounded bg-content/10 px-1.5 py-0.5 font-mono text-content/75">
                              {post.score}
                            </span>
                          </div>
                          <div className="mt-1 text-[12px] font-medium leading-snug text-content">
                            {post.title}
                          </div>
                          <div className="mt-0.5 text-[11px] text-content/55">{post.preview}</div>
                        </div>
                      ))}
                    </div>
                  </section>

                  {/* 3. HR & Talent Pipeline Widget */}
                  <section
                    aria-label="HR and Hiring Pipeline"
                    data-company-hr-widget
                    className="rounded-2xl border border-content/10 bg-content/[0.03] p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="size-2.5 rounded-full bg-violet-500" />
                        <h3 className="text-[13px] font-semibold text-content">
                          HR · Hiring &amp; Team Pulse
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          triggerComingSoon(
                            "HR Talent Shortlist",
                            "Review AI-scored resumes, interview rubrics, and automated onboarding packs — coming soon.",
                          )
                        }
                        className="text-[11px] font-medium text-accent hover:underline"
                      >
                        Shortlist →
                      </button>
                    </div>
                    <div className="mt-2.5 space-y-2 text-[11.5px]">
                      <div className="flex items-center justify-between rounded-lg border border-content/10 bg-content/[0.03] px-2.5 py-2">
                        <div className="flex items-center gap-2">
                          <User className="size-3.5 text-violet-400" />
                          <span className="font-medium text-content">Senior Rust Engineer</span>
                        </div>
                        <span className="rounded-full bg-violet-500/15 px-2 py-0.5 text-[10px] font-semibold text-violet-300">
                          4 / 14 Top Match
                        </span>
                      </div>
                      <div className="flex items-center justify-between rounded-lg border border-content/10 bg-content/[0.03] px-2.5 py-2">
                        <div className="flex items-center gap-2">
                          <Check className="size-3.5 text-emerald-400" />
                          <span className="font-medium text-content">Onboarding &amp; Team Pulse</span>
                        </div>
                        <span className="text-[10.5px] text-emerald-400">92% Healthy</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        triggerComingSoon(
                          "Schedule Interviews",
                          "People Bot automatically coordinates candidate slots against your real calendar — coming soon.",
                        )
                      }
                      className="mt-3 inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-lg border border-content/15 bg-content/[0.04] text-[11.5px] font-medium text-content/85 hover:bg-content/10"
                    >
                      <Zap className="size-3 text-accent" />
                      <span>Review 4 Shortlisted Candidates</span>
                    </button>
                  </section>
                </div>
              </div>
            </div>
          </div>

          {comingSoon ? (
            <StudioComingSoon
              badge="Company HQ Preview"
              featureLabel={comingSoon.label}
              description={comingSoon.detail}
              words={COMPANY_FALLING_WORDS}
              onDismiss={() => setComingSoon(null)}
            />
          ) : null}
        </main>
      </div>
    </div>
  );
}
