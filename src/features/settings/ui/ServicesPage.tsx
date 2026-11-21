// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Bot,
  Brain,
  ChartBreakoutSquare,
  Gauge,
  Globe,
  RefreshCw,
  Terminal,
  WandSparkles,
  type IconComponent,
} from "../../../shared/ui/icons";
import { openInSystemBrowser } from "../../browser/model/browserTabs";
import { requestAgentTerminal } from "../../terminal/model/openAgentTerminal";
import {
  checkServices,
  LIVE_CHECKS,
  SERVICES,
  type Service,
  type ServiceChecks,
  type ServiceId,
  type ServiceState,
} from "../model/services";
import { fanLines, type ServiceLine } from "../model/servicesLines";
import {
  fetchSoftware,
  installAction,
  installLabel,
  softwareWords,
  type InstallAction,
  type SoftwareStatus,
} from "../model/software";
import { Group } from "./settingsControls";
import { WatchmanFolder } from "./WatchmanFolder";

/** How often the page asks again while it is open. */
const RECHECK_MS = 30_000;

const ICONS: Record<ServiceId, IconComponent> = {
  inmem: Brain,
  incode: Terminal,
  inbrowse: Globe,
  inagent: Bot,
  insi: RefreshCw,
  inveda: ChartBreakoutSquare,
  inlang: WandSparkles,
  manthan: Gauge,
};

/** What the Install button does: the terminal that runs the command, or the project's page. */
function runInstall(action: InstallAction) {
  if (action.kind === "terminal") requestAgentTerminal(action.agent);
  else void openInSystemBrowser(action.url).catch(() => undefined);
}

/**
 * SETTINGS › SERVICES (the owner, 2026-11-15, rebuilt 2026-11-20): Watchman on the LEFT, every other service on the RIGHT,
 * each joined to Watchman by its OWN STRAIGHT LINE (`servicesLines.ts`): no curve, no line shared, no box inside a side
 * box. Watchman is a folder whose cards rise on hover (`WatchmanFolder.tsx`). Data moves only along the lines of services
 * Watchman is really connected to; the rest say they are not, and their lines stay still and dashed.
 *
 * The right side has two lists, both one box a row: the Incord services, and the software Watchman works with (Claude Code,
 * Codex, GitHub Copilot, Git, Blender: `software.ts`), each installed or not with its version, and a missing one an Install
 * button that runs the project's own command in a Watchman terminal.
 */
export function ServicesPage({
  checks = LIVE_CHECKS,
  loadSoftware = fetchSoftware,
  install = runInstall,
}: {
  checks?: ServiceChecks;
  loadSoftware?: () => Promise<SoftwareStatus[]>;
  install?: (action: InstallAction) => void;
}) {
  const [states, setStates] = useState<Record<ServiceId, ServiceState> | null>(null);
  const [software, setSoftware] = useState<SoftwareStatus[] | "unavailable" | null>(null);
  const [lines, setLines] = useState<ServiceLine[]>([]);
  const stage = useRef<HTMLDivElement>(null);
  const folder = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLElement>());
  const rowRef = (id: string) => (element: HTMLElement | null) => {
    if (element) rows.current.set(id, element);
    else rows.current.delete(id);
  };

  useEffect(() => {
    let live = true;
    const run = () => {
      void checkServices(checks).then((next) => {
        if (live) setStates(next);
      });
      loadSoftware().then(
        // An answer that is not a list (no program to ask, a stub) is no data: the page says so, never maps it.
        (next) => live && setSoftware(Array.isArray(next) ? next : "unavailable"),
        () => live && setSoftware("unavailable"),
      );
    };
    run();
    const id = window.setInterval(run, RECHECK_MS);
    // Back from a terminal that installed something: look again at once.
    window.addEventListener("focus", run);
    return () => {
      live = false;
      window.clearInterval(id);
      window.removeEventListener("focus", run);
    };
  }, [checks, loadSoftware]);

  // Each line runs from Watchman's right edge, at its middle, to the middle of its box's left edge.
  const measure = useCallback(() => {
    const around = stage.current?.getBoundingClientRect();
    const at = folder.current?.getBoundingClientRect();
    if (!around || !at) return;
    const from = { x: at.right - around.left, y: at.top - around.top + at.height / 2 };
    const boxes = [...rows.current].map(([id, element]) => {
      const box = element.getBoundingClientRect();
      return { id, left: box.left - around.left, top: box.top - around.top, height: box.height };
    });
    setLines(fanLines(from, boxes));
  }, []);
  useLayoutEffect(measure, [measure, states, software]);
  useEffect(() => {
    const node = stage.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const row of rows.current.values()) observer.observe(row);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, states, software]);

  const connected = states ? SERVICES.filter((s) => states[s.id].connected).length : 0;
  const here = Array.isArray(software) ? software.filter((s) => s.installed).length : 0;
  const flowing = new Set<string>([
    ...SERVICES.filter((s) => states?.[s.id].connected).map((s) => s.name),
    ...(Array.isArray(software) ? software.filter((s) => s.installed).map((s) => s.name) : []),
  ]);

  return (
    <Group
      title="Services"
      description="Watchman on the left, every other service on the right, each joined to it by its own line. A line is lit only while that service is connected or installed on this computer."
    >
      <div ref={stage} className="relative flex items-center gap-20">
        <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible">
          {lines.map((line) => {
            const on = flowing.has(line.id);
            return (
              <line
                key={line.id}
                data-service-link={line.id}
                data-flowing={on || undefined}
                x1={line.x1}
                y1={line.y1}
                x2={line.x2}
                y2={line.y2}
                strokeWidth={on ? 1.5 : 1}
                strokeLinecap="round"
                className={on ? "services-line-flow stroke-accent/70" : "stroke-content/25"}
                strokeDasharray={on ? undefined : "3 5"}
              />
            );
          })}
        </svg>

        <div data-services-hub className="flex w-44 shrink-0 flex-col items-center gap-3 self-center pt-8 text-center">
          <div ref={folder}>
            <WatchmanFolder />
          </div>
          <div>
            <div className="text-[14px] font-semibold text-content">Watchman</div>
            <div className="mt-0.5 text-[11px] leading-snug text-content/55">
              {states
                ? `${connected} of ${SERVICES.length} Incord services connected`
                : "Checking services…"}
              {Array.isArray(software) ? ` · ${here} of ${software.length} programs installed` : ""}
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <SideLabel>Incord services</SideLabel>
          {SERVICES.map((service) => (
            <ServiceRow key={service.id} service={service} state={states?.[service.id] ?? null} rowRef={rowRef(service.name)} />
          ))}
          <SideLabel>Programs Watchman works with</SideLabel>
          {software === "unavailable" ? (
            <p className="px-1 text-[12px] text-content/55">Watchman could not check what is installed on this computer.</p>
          ) : software === null ? (
            <p className="px-1 text-[12px] text-content/45">Checking what is installed…</p>
          ) : (
            software.map((item) => (
              <SoftwareRow key={item.id} item={item} rowRef={rowRef(item.name)} onInstall={() => install(installAction(item))} />
            ))
          )}
        </div>
      </div>
    </Group>
  );
}

function SideLabel({ children }: { children: string }) {
  return <div className="px-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wide text-content/40 first:pt-0">{children}</div>;
}

/** One Incord service: a single box, joined to Watchman by the line drawn to its left edge. */
function ServiceRow({
  service,
  state,
  rowRef,
}: {
  service: Service;
  state: ServiceState | null;
  rowRef: (element: HTMLElement | null) => void;
}) {
  const connected = state?.connected === true;
  const Icon = ICONS[service.id];
  return (
    <div
      ref={rowRef}
      data-service={service.name}
      data-connected={String(connected)}
      className={`flex min-w-0 items-center gap-3 rounded-lg border px-3 py-2 ${
        connected ? "border-accent/45 bg-content/[0.04]" : "border-content/12 bg-content/[0.03]"
      }`}
    >
      <Icon className={`size-4 shrink-0 ${connected ? "text-accent" : "text-content/40"}`} strokeWidth={1.75} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold text-content">{service.name}</div>
        <div className="truncate text-[11px] text-content/50">{service.tagline}</div>
      </div>
      <div title={state?.note} className={`flex shrink-0 items-center gap-1.5 text-[11px] ${connected ? "text-emerald-400" : "text-content/45"}`}>
        <Dot on={connected} />
        <span>{state == null ? "Checking…" : connected ? "Connected" : "Not connected"}</span>
      </div>
    </div>
  );
}

/** One program: whether it is here and its version, and for a missing one the button that installs it. */
function SoftwareRow({
  item,
  rowRef,
  onInstall,
}: {
  item: SoftwareStatus;
  rowRef: (element: HTMLElement | null) => void;
  onInstall: () => void;
}) {
  const action = installAction(item);
  return (
    <div
      ref={rowRef}
      data-software={item.id}
      data-installed={String(item.installed)}
      className={`flex min-w-0 items-center gap-3 rounded-lg border px-3 py-2 ${
        item.installed ? "border-accent/45 bg-content/[0.04]" : "border-content/12 bg-content/[0.03]"
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold text-content">{item.name}</div>
        <div className="truncate text-[11px] text-content/50">{item.purpose}</div>
        {!item.installed && action.kind === "terminal" ? (
          <div data-software-command className="mt-1 truncate font-mono text-[10.5px] text-content/40" title={action.command}>
            Runs in a Watchman terminal: {action.command}
          </div>
        ) : null}
      </div>
      <div title={item.path ?? undefined} className={`flex shrink-0 items-center gap-1.5 text-[11px] ${item.installed ? "text-emerald-400" : "text-content/45"}`}>
        <Dot on={item.installed} />
        <span data-software-status>{softwareWords(item)}</span>
      </div>
      {item.installed ? null : (
        <button type="button" data-software-install={item.id} className="btn btn-xs shrink-0" onClick={onInstall}>
          {installLabel(action)}
        </button>
      )}
    </div>
  );
}

function Dot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={`size-1.5 shrink-0 rounded-full ${on ? "bg-emerald-400 shadow-[0_0_6px_rgb(52_211_153)]" : "bg-content/30"}`}
    />
  );
}
