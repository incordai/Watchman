// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Bot,
  Brain,
  ChartBreakoutSquare,
  Gauge,
  GitBranch,
  Github,
  Globe,
  Palette,
  Plug,
  RefreshCw,
  Sparkles,
  Terminal,
  WandSparkles,
  Wrench,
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
import { curveLines, type HubSide, type ServiceCurve } from "../model/servicesLines";
import {
  fetchSoftware,
  installAction,
  installLabel,
  isAiProvider,
  softwareShort,
  softwareWords,
  type InstallAction,
  type SoftwareStatus,
} from "../model/software";
import { FolderBox, WatchmanFolder } from "./WatchmanFolder";

/** How often the page asks again while it is open. */
const RECHECK_MS = 30_000;

/** Each service's own icon. */
const SERVICE_ICONS: Record<ServiceId, IconComponent> = {
  inmem: Brain,
  incode: Terminal,
  inbrowse: Globe,
  inagent: Bot,
  insi: RefreshCw,
  inveda: ChartBreakoutSquare,
  inlang: WandSparkles,
  manthan: Gauge,
};

/** Each program's own icon; one the app learns of later gets the wrench until it is given its own. */
const SOFTWARE_ICONS: Record<string, IconComponent> = {
  claude: Sparkles,
  codex: Plug,
  copilot: Github,
  git: GitBranch,
  blender: Palette,
};

/** What the Install button does: the terminal that runs the command, or the project's page. */
function runInstall(action: InstallAction) {
  if (action.kind === "terminal") requestAgentTerminal(action.agent);
  else void openInSystemBrowser(action.url).catch(() => undefined);
}

/** Whether the person asked their system for less motion: the connectors then stay still (SMIL does not read the CSS query). */
function usePrefersReducedMotion(): boolean {
  const query = () => {
    try {
      return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    } catch {
      return null;
    }
  };
  const [reduced, setReduced] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const media = query();
    if (!media) return;
    const sync = () => setReduced(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, []);
  return reduced;
}

/** One packet of data on a connector: it travels along the path once every nine seconds and is seen only on the way. */
function Packet({ pathId, begin, back }: { pathId: string; begin: string; back?: boolean }) {
  return (
    <circle r={back ? 2 : 2.6} className="fill-accent" opacity="0" data-service-packet={back ? "back" : "out"}>
      <animateMotion dur="9s" begin={begin} repeatCount="indefinite" calcMode="linear" keyPoints={back ? "1;1;0;0" : "0;0;1;1"} keyTimes="0;0;0.12;1">
        <mpath href={`#${pathId}`} />
      </animateMotion>
      <animate attributeName="opacity" dur="9s" begin={begin} repeatCount="indefinite" calcMode="discrete" values="0;1;0" keyTimes="0;0;0.12" />
    </circle>
  );
}

/**
 * SETTINGS › SERVICES (the owner, 2026-11-15; rebuilt 2026-11-21, after the README's system diagram; laid out from the owner's
 * sketch 2026-11-22 so it fits on one page): Watchman's big folder at the TOP, in the middle, and below it three groups,
 * "Software" on the left, "Incord services" in the centre (two columns) and "AI providers" on the right, each item the SAME
 * black folder, small, with its own icon, name and state on its front. A smooth curved connector (`servicesLines.ts`) joins
 * Watchman to every item, leaving Watchman's side nearest its group and entering the folder's outer side; on a
 * connected service or an installed program dashes flow along it and packets travel it, out and back; on any other it is a
 * quiet grey dashed line. EVERYTHING SITS DIRECTLY ON THE PAGE'S OWN BACKGROUND: no panel, no card around a group, no backdrop
 * shape; the group titles are plain text. A missing program's folder carries its Install button (the project's own command, in
 * a Watchman terminal).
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
  const [curves, setCurves] = useState<ServiceCurve[]>([]);
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const reduced = usePrefersReducedMotion();
  const uid = useId().replace(/:/g, "");
  const stage = useRef<HTMLDivElement>(null);
  const hub = useRef<HTMLElement | null>(null);
  const folders = useRef(new Map<string, Joined>());
  // Each folder with the side of Watchman its line leaves and the side of the folder it enters (`servicesLines.ts`).
  const folderRef = (id: string, from: HubSide, enter: "left" | "right") => (element: HTMLElement | null) => {
    if (element) folders.current.set(id, { element, from, enter });
    else folders.current.delete(id);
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

  // Each connector runs from Watchman's side nearest its group to the middle of its folder's outer side.
  const measure = useCallback(() => {
    const around = stage.current?.getBoundingClientRect();
    const at = hub.current?.getBoundingClientRect();
    if (!around || !at) return;
    const from = { left: at.left - around.left, top: at.top - around.top, width: at.width, height: at.height };
    const boxes = [...folders.current].map(([id, { element, from: side, enter }]) => {
      const box = element.getBoundingClientRect();
      return { id, from: side, enter, left: box.left - around.left, top: box.top - around.top, width: box.width, height: box.height };
    });
    setOrigin({ x: from.left + from.width / 2, y: from.top + from.height });
    setCurves(curveLines(from, boxes));
  }, []);
  useLayoutEffect(measure, [measure, states, software]);
  useEffect(() => {
    const node = stage.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const folder of folders.current.values()) observer.observe(folder.element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, states, software]);

  const flowing = new Set<string>([
    ...SERVICES.filter((s) => states?.[s.id].connected).map((s) => s.name),
    ...(Array.isArray(software) ? software.filter((s) => s.installed).map((s) => s.name) : []),
  ]);

  return (
    // No title of its own: the Settings section's header already says "Services" and what the page shows (the owner,
    // 2026-11-22: the title was on the page twice).
    <div data-services-page className="flex flex-col gap-6">
      <div ref={stage} data-services-stage className="relative flex flex-col items-center gap-10 pb-2">
        <svg aria-hidden data-services-links className="pointer-events-none absolute inset-0 size-full overflow-visible">
          {origin && !reduced && flowing.size > 0 ? (
            <circle cx={origin.x} cy={origin.y} r={9} fill="none" strokeWidth={1.2} strokeDasharray="3 4" className="stroke-accent/60" data-services-hub-ring>
              <animateTransform attributeName="transform" type="rotate" from={`0 ${origin.x} ${origin.y}`} to={`360 ${origin.x} ${origin.y}`} dur="6s" repeatCount="indefinite" />
            </circle>
          ) : null}
          {curves.map((curve, index) => {
            const on = flowing.has(curve.id);
            const pathId = `${uid}-link-${index}`;
            // Each connector's packets start at their own moment, so the page is never all in step.
            const out = `${((index * 0.7) % 9).toFixed(1)}s`;
            const back = `${((index * 0.7 + 4.5) % 9).toFixed(1)}s`;
            return (
              <g key={curve.id}>
                <path
                  id={pathId}
                  data-service-link={curve.id}
                  data-flowing={on || undefined}
                  d={curve.d}
                  fill="none"
                  strokeWidth={on ? 1.4 : 1}
                  strokeLinecap="round"
                  strokeDasharray={on ? "5 5" : "3 5"}
                  className={on ? "stroke-accent/70" : "stroke-content/25"}
                >
                  {on && !reduced ? <animate attributeName="stroke-dashoffset" from="0" to="-20" dur="1s" repeatCount="indefinite" /> : null}
                </path>
                {on && !reduced ? (
                  <>
                    <Packet pathId={pathId} begin={out} />
                    <Packet pathId={pathId} begin={back} back />
                  </>
                ) : null}
              </g>
            );
          })}
        </svg>

        {/* Watchman's name is on its folder's front, none under it; each group's count is on its own title line (the owner, 2026-11-22). */}
        <div data-services-hub className="flex shrink-0 flex-col items-center text-center">
          <WatchmanFolder folderRef={(element) => void (hub.current = element)}>
            <div className="text-[14px] font-semibold leading-tight">Watchman</div>
          </WatchmanFolder>
        </div>

        <Groups states={states} software={software} folderRef={folderRef} install={install} />
      </div>
    </div>
  );
}

/** A folder on the page, with the side of Watchman its line leaves and the side of the folder it enters. */
type Joined = { element: HTMLElement; from: HubSide; enter: "left" | "right" };
type FolderRefFor = (id: string, from: HubSide, enter: "left" | "right") => (element: HTMLElement | null) => void;

/**
 * A group's title line: its name on the left, and on the right how many it holds and how many of them are on (the owner,
 * 2026-11-22: "Services 8 · active 2" beside the title, not in Watchman's box). `on` is null while it is still being checked.
 */
function GroupTitle({ title, total, on, word }: { title: string; total: number; on: number | null; word: string }) {
  return (
    <h3 className="flex items-baseline justify-between gap-4 text-[10.5px] font-semibold uppercase tracking-wide text-content/45">
      <span>{title}</span>
      <span data-group-count className="font-medium normal-case tracking-normal tabular-nums">
        {on === null ? `${total}` : `${total} · ${on} ${word}`}
      </span>
    </h3>
  );
}

/**
 * The three groups under Watchman (the owner's sketch, 2026-11-22): Software on the left, its lines from Watchman's left
 * side into each folder's left; the Incord services in the centre, two columns, their lines from Watchman's bottom into each
 * folder's outer side; the AI providers on the right, from Watchman's right side into each folder's right. The gaps between
 * the groups are where the lines run.
 */
function Groups({
  states,
  software,
  folderRef,
  install,
}: {
  states: Record<ServiceId, ServiceState> | null;
  software: SoftwareStatus[] | "unavailable" | null;
  folderRef: FolderRefFor;
  install: (action: InstallAction) => void;
}) {
  const rows = Math.ceil(SERVICES.length / 2);
  const inGroup = (group: "software" | "providers") =>
    Array.isArray(software) ? software.filter((item) => isAiProvider(item) === (group === "providers")) : [];
  const installed = (group: "software" | "providers") => (Array.isArray(software) ? inGroup(group).filter((item) => item.installed).length : null);
  const connected = states ? SERVICES.filter((s) => states[s.id].connected).length : null;
  const programs = (group: "software" | "providers") => {
    if (software === "unavailable") return <p className="mt-2 max-w-40 text-center text-[12px] text-content/55">Watchman could not check what is installed on this computer.</p>;
    if (software === null) return <p className="mt-2 text-center text-[12px] text-content/45">Checking what is installed…</p>;
    const side = group === "software" ? "left" : "right";
    return (
      <div className="mt-2 flex flex-col items-center gap-2">
        {inGroup(group).map((item) => (
          <SoftwareFolder key={item.id} item={item} folderRef={folderRef(item.name, side, side)} onInstall={() => install(installAction(item))} />
        ))}
      </div>
    );
  };
  return (
    <div data-services-groups className="flex w-full items-start justify-center gap-24">
      <section data-services-group="software">
        <GroupTitle title="Software" total={inGroup("software").length} on={installed("software")} word="installed" />
        {programs("software")}
      </section>
      <section data-services-group="services">
        <GroupTitle title="Incord services" total={SERVICES.length} on={connected} word="active" />
        <div className="mt-2 grid grid-flow-col gap-x-6 gap-y-2" style={{ gridTemplateRows: `repeat(${rows}, auto)` }}>
          {SERVICES.map((service, index) => (
            <ServiceFolder
              key={service.id}
              service={service}
              state={states?.[service.id] ?? null}
              folderRef={folderRef(service.name, "bottom", index < rows ? "left" : "right")}
            />
          ))}
        </div>
      </section>
      <section data-services-group="providers">
        <GroupTitle title="AI providers" total={inGroup("providers").length} on={installed("providers")} word="installed" />
        {programs("providers")}
      </section>
    </div>
  );
}

/** What is written on a small folder's front: its icon, its name, and where it stands. */
function Front({ Icon, name, state, on, title, children }: { Icon: IconComponent; name: string; state: string; on: boolean; title?: string; children?: ReactNode }) {
  return (
    <>
      <Icon className={`size-3.5 shrink-0 ${on ? "text-accent" : "text-content/55"}`} strokeWidth={1.75} />
      <div className="max-w-full truncate text-[11px] font-semibold leading-tight">{name}</div>
      <div title={title} data-folder-state className={`flex max-w-full items-center gap-1 text-[9.5px] leading-tight ${on ? "text-emerald-700 dark:text-emerald-300" : "text-content/55"}`}>
        <span aria-hidden className={`size-1 shrink-0 rounded-full ${on ? "bg-emerald-500 shadow-[0_0_5px_rgb(52_211_153)]" : "bg-content/35"}`} />
        <span className="truncate">{state}</span>
      </div>
      {children}
    </>
  );
}

/** One Incord service: a small folder, joined to Watchman by the curve that ends at its left edge. */
function ServiceFolder({ service, state, folderRef }: { service: Service; state: ServiceState | null; folderRef: (element: HTMLElement | null) => void }) {
  const connected = state?.connected === true;
  return (
    <FolderBox size="small" folderRef={folderRef} data-service={service.name} data-connected={String(connected)}>
      <Front Icon={SERVICE_ICONS[service.id]} name={service.name} on={connected} title={state?.note ?? service.tagline} state={state == null ? "Checking…" : connected ? "Connected" : "Not connected"} />
    </FolderBox>
  );
}

/** One program: a small folder with whether it is here and its version, and for a missing one the button that installs it. */
function SoftwareFolder({ item, folderRef, onInstall }: { item: SoftwareStatus; folderRef: (element: HTMLElement | null) => void; onInstall: () => void }) {
  const action = installAction(item);
  return (
    <FolderBox size="small" folderRef={folderRef} data-software={item.id} data-installed={String(item.installed)}>
      <Front Icon={SOFTWARE_ICONS[item.id] ?? Wrench} name={item.name} on={item.installed} title={`${item.purpose}. ${softwareWords(item)}`} state={softwareShort(item)}>
        {item.installed ? null : (
          <button
            type="button"
            data-software-install={item.id}
            data-software-command={action.kind === "terminal" ? action.command : undefined}
            title={action.kind === "terminal" ? `Runs in a Watchman terminal: ${action.command}` : "Opens the project's download page"}
            className="mt-0.5 max-w-full truncate rounded border border-content/40 bg-content/10 px-1.5 text-[9px] leading-[14px] text-content hover:bg-content/20"
            onClick={onInstall}
          >
            {installLabel(action)}
          </button>
        )}
      </Front>
    </FolderBox>
  );
}
