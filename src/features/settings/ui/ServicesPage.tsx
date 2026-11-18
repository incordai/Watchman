// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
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
import {
  checkServices,
  LIVE_CHECKS,
  SERVICES,
  type Service,
  type ServiceChecks,
  type ServiceId,
  type ServiceState,
} from "../model/services";
import { Group } from "./settingsControls";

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

/**
 * SETTINGS › SERVICES (the owner, 2026-11-15): Watchman on top, every Incord service a
 * folder linked to it, and data moving only along the links of the services Watchman is
 * really connected to; the rest say they are not connected and their links stay still.
 * The links: one spine down from Watchman, each folder joined to it (two columns from
 * `sm` up, one column below), drawn in CSS so the figure fits any width.
 */
export function ServicesPage({ checks = LIVE_CHECKS }: { checks?: ServiceChecks }) {
  const [states, setStates] = useState<Record<ServiceId, ServiceState> | null>(null);
  useEffect(() => {
    let live = true;
    const run = () =>
      void checkServices(checks).then((next) => {
        if (live) setStates(next);
      });
    run();
    const id = window.setInterval(run, RECHECK_MS);
    return () => {
      live = false;
      window.clearInterval(id);
    };
  }, [checks]);
  const connected = states ? SERVICES.filter((s) => states[s.id].connected).length : 0;
  return (
    <Group
      title="Services"
      description="Every Incord service and whether Watchman is connected to it on this machine. Data moves only along a connected link."
    >
      <div className="flex flex-col items-start sm:items-center">
        <Hub connected={connected} known={states != null} />
        <span aria-hidden className="ml-3 h-5 w-px bg-content/20 sm:ml-0" />
        <ul className="grid w-full grid-cols-1 gap-y-3 sm:grid-cols-2 sm:gap-x-16">
          {SERVICES.map((service, index) => (
            <ServiceCell
              key={service.id}
              service={service}
              state={states?.[service.id] ?? null}
              side={index % 2 === 0 ? "left" : "right"}
              lastRow={index >= SERVICES.length - 2}
              last={index === SERVICES.length - 1}
            />
          ))}
        </ul>
      </div>
    </Group>
  );
}

function Hub({ connected, known }: { connected: number; known: boolean }) {
  return (
    <div
      data-services-hub
      className="flex items-center gap-3 rounded-xl border border-accent/40 bg-accent/10 px-4 py-2.5 shadow-[0_0_24px_color-mix(in_srgb,var(--color-accent)_20%,transparent)]"
    >
      <img src={`${import.meta.env.BASE_URL}watchman.png`} alt="" draggable={false} className="size-8 rounded-lg" />
      <div className="min-w-0">
        <div className="text-[14px] font-semibold text-content">Watchman</div>
        <div className="text-[11px] text-content/55">
          {known ? `${connected} of ${SERVICES.length} services connected` : "Checking services…"}
        </div>
      </div>
    </div>
  );
}

/**
 * One service: its folder, its link to the spine and the spine's piece beside it. From
 * `sm` up the spine runs down the middle of the 4rem gap between the columns: a left
 * folder draws that piece and both draw a link across their half of the gap. Below `sm`
 * the spine runs down the left, 0.75rem in, and every folder is joined to it.
 */
function ServiceCell({
  service,
  state,
  side,
  lastRow,
  last,
}: {
  service: Service;
  state: ServiceState | null;
  side: "left" | "right";
  lastRow: boolean;
  last: boolean;
}) {
  const connected = state?.connected === true;
  const Icon = ICONS[service.id];
  const narrowSpine = last ? "bottom-1/2" : "-bottom-3";
  const wideSpine = side === "left" ? (lastRow ? "sm:block sm:bottom-1/2" : "sm:block sm:-bottom-3") : "sm:hidden";
  const wideLink = side === "left" ? "sm:left-auto sm:-right-8" : "sm:-left-8";
  return (
    <li data-service={service.name} data-connected={String(connected)} className="relative pl-8 sm:pl-0">
      {/* The spine beside it. */}
      <span
        aria-hidden
        className={`absolute top-0 left-3 w-px bg-content/20 ${narrowSpine} sm:left-auto sm:-right-8 ${wideSpine}`}
      />
      {/* Its link to the spine; data moves along it only while connected. */}
      <span
        aria-hidden
        data-service-link={service.name}
        data-flowing={connected || undefined}
        className={`absolute top-1/2 left-3 w-5 sm:w-8 ${wideLink} ${
          connected ? "h-px bg-accent/70" : "border-t border-dashed border-content/25"
        }`}
      >
        {connected ? <span className="service-packet" /> : null}
      </span>
      <FolderBox service={service} state={state} connected={connected} Icon={Icon} />
    </li>
  );
}

function FolderBox({
  service,
  state,
  connected,
  Icon,
}: {
  service: Service;
  state: ServiceState | null;
  connected: boolean;
  Icon: IconComponent;
}) {
  const edge = connected ? "border-accent/45" : "border-content/12";
  return (
    <div className="relative pt-2">
      {/* The folder's tab. */}
      <span aria-hidden className={`absolute top-0 left-3 h-2.5 w-14 rounded-t-md border border-b-0 ${edge} bg-content/[0.06]`} />
      <div className={`relative rounded-lg border ${edge} bg-content/[0.04] px-3 py-2.5`}>
        <div className="flex min-w-0 items-center gap-2">
          <Icon className={`size-4 shrink-0 ${connected ? "text-accent" : "text-content/40"}`} strokeWidth={1.75} />
          <span className="min-w-0 truncate text-[13px] font-semibold text-content">{service.name}</span>
        </div>
        <div className="mt-0.5 truncate text-[11px] text-content/50">{service.tagline}</div>
        <div
          title={state?.note}
          className={`mt-2 flex items-center gap-1.5 text-[11px] ${connected ? "text-emerald-400" : "text-content/45"}`}
        >
          <span
            aria-hidden
            className={`size-1.5 shrink-0 rounded-full ${
              connected ? "bg-emerald-400 shadow-[0_0_6px_rgb(52_211_153)]" : "bg-content/30"
            }`}
          />
          <span className="truncate">{state == null ? "Checking…" : connected ? "Connected" : "Not connected"}</span>
        </div>
      </div>
    </div>
  );
}
