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
import { curveLines, type ServiceCurve } from "../model/servicesLines";
import {
  fetchSoftware,
  installAction,
  installLabel,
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
 * SETTINGS › SERVICES (the owner, 2026-11-15; rebuilt 2026-11-21, after the README's system diagram): Watchman's big folder on
 * the left, and on the right two groups, "Incord services" and "Software", each item the SAME black folder, small, with its own
 * icon, name and state on its front. A smooth curved connector (`servicesLines.ts`) joins Watchman to every item; on a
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
  const folders = useRef(new Map<string, HTMLElement>());
  const folderRef = (id: string) => (element: HTMLElement | null) => {
    if (element) folders.current.set(id, element);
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

  // Each connector runs from Watchman's right edge to the middle of its folder's left edge.
  const measure = useCallback(() => {
    const around = stage.current?.getBoundingClientRect();
    const at = hub.current?.getBoundingClientRect();
    if (!around || !at) return;
    const from = { x: at.right - around.left, y: at.top - around.top + at.height / 2, height: at.height };
    const boxes = [...folders.current].map(([id, element]) => {
      const box = element.getBoundingClientRect();
      return { id, left: box.left - around.left, top: box.top - around.top, height: box.height };
    });
    setOrigin({ x: from.x, y: from.y });
    setCurves(curveLines(from, boxes));
  }, []);
  useLayoutEffect(measure, [measure, states, software]);
  useEffect(() => {
    const node = stage.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const folder of folders.current.values()) observer.observe(folder);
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
    <div data-services-page className="flex flex-col gap-6">
      <div>
        <h2 className="text-[13px] font-semibold text-content">Services</h2>
        <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-content/45">
          Watchman in the big folder, every service and program Watchman works with in a small one, each joined to it by its own
          curve. Data moves along a curve only while that service is connected or that program is installed on this computer.
        </p>
      </div>

      <div ref={stage} data-services-stage className="relative flex items-center gap-28 pb-2">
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

        <div data-services-hub className="flex shrink-0 flex-col items-center gap-3 text-center">
          <WatchmanFolder folderRef={(element) => void (hub.current = element)} />
          <div>
            <div className="text-[14px] font-semibold text-content">Watchman</div>
            <div className="mt-0.5 max-w-44 text-[11px] leading-snug text-content/55">
              {states ? `${connected} of ${SERVICES.length} Incord services connected` : "Checking services…"}
              {Array.isArray(software) ? ` · ${here} of ${software.length} programs installed` : ""}
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-7">
          <section data-services-group="services">
            <h3 className="text-[10.5px] font-semibold uppercase tracking-wide text-content/45">Incord services</h3>
            <div className="mt-2 flex flex-col gap-2">
              {SERVICES.map((service) => (
                <ServiceFolder key={service.id} service={service} state={states?.[service.id] ?? null} folderRef={folderRef(service.name)} />
              ))}
            </div>
          </section>
          <section data-services-group="software">
            <h3 className="text-[10.5px] font-semibold uppercase tracking-wide text-content/45">Software</h3>
            {software === "unavailable" ? (
              <p className="mt-2 text-[12px] text-content/55">Watchman could not check what is installed on this computer.</p>
            ) : software === null ? (
              <p className="mt-2 text-[12px] text-content/45">Checking what is installed…</p>
            ) : (
              <div className="mt-2 flex flex-col gap-2">
                {software.map((item) => (
                  <SoftwareFolder key={item.id} item={item} folderRef={folderRef(item.name)} onInstall={() => install(installAction(item))} />
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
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
