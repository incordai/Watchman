// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState } from "react";
import { projectName } from "../../../shared/lib/paths";
import { QrCode } from "../../../shared/ui/QrCode";
import { checkLinkName, saveSiteLink, siteLinkOf, siteLinks, takenLinkNames } from "../model/projectSiteLinks";
import type { SiteStart } from "../model/projectSite";
import {
  detectProjectSite,
  restartOnNetwork,
  runSite,
  waitForPort,
  type SiteHost,
} from "../model/projectSiteRun";

type Phase =
  | { state: "reading" }
  | { state: "unknown" }
  | { state: "ready"; start: SiteStart }
  | { state: "starting"; start: SiteStart; terminalId: string; command: string }
  | { state: "running"; start: SiteStart; terminalId: string; port: number; network: boolean }
  | { state: "failed"; start: SiteStart; terminalId: string; command: string };

const BUTTON = "btn btn-xs";
const PRIMARY = "btn btn-primary btn-xs";

function useProjectSiteController(folder: string, host: SiteHost) {
  const [phase, setPhase] = useState<Phase>({ state: "reading" });
  const [link, setLink] = useState(() => siteLinkOf(folder));
  const [lan, setLan] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    void detectProjectSite(host, folder).then((start) => {
      if (alive.current) setPhase(start ? { state: "ready", start } : { state: "unknown" });
    });
    void host.lanAddress().then((address) => {
      if (alive.current) setLan(address);
    });
  }, [host, folder]);

  const watchPort = useCallback(
    async (start: SiteStart, terminalId: string, command: string, since = 0) => {
      const found = await waitForPort(host, terminalId, 60_000, since);
      if (!alive.current) return;
      if (!found) {
        setPhase({ state: "failed", start, terminalId, command });
        return;
      }
      saveSiteLink(folder, { name: link.name, port: found.port });
      setLink((current) => ({ ...current, port: found.port }));
      setPhase({ state: "running", start, terminalId, port: found.port, network: found.network });
    },
    [host, folder, link.name],
  );

  const start = async (ready: SiteStart) => {
    setBusy(true);
    try {
      const run = await runSite(host, folder, ready, { name: link.name });
      setPhase({ state: "starting", start: ready, terminalId: run.terminalId, command: run.command });
      await watchPort(ready, run.terminalId, run.command);
    } catch {
      setPhase({ state: "failed", start: ready, terminalId: "", command: ready.command });
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const restartForPhone = async (running: Extract<Phase, { state: "running" }>) => {
    setBusy(true);
    try {
      const since = ((await host.read(running.terminalId)) ?? "").length;
      const run = await restartOnNetwork(host, running.terminalId, running.start);
      setPhase({ state: "starting", start: running.start, terminalId: run.terminalId, command: run.command });
      await watchPort(running.start, run.terminalId, run.command, since);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return { phase, link, setLink, lan, busy, start, restartForPhone };
}

/**
 * One project's site, in a small glass panel (the owner, 2026-11-22, project links phase 1): what Watchman will run, a
 * button that runs it in a Watchman terminal, the link named after the project to open in the Watchman Browser, and
 * the link and QR code for a phone on the same Wi-Fi, with a plain note when the site listens only on this computer.
 */
export function ProjectSitePanel({ folder, host }: { folder: string; host: SiteHost }) {
  const { phase, link, setLink, lan, busy, start, restartForPhone } = useProjectSiteController(folder, host);
  const [draft, setDraft] = useState(link.name);
  const [nameError, setNameError] = useState<string | null>(null);

  const rename = () => {
    const checked = checkLinkName(draft, folder, takenLinkNames());
    if (!checked.ok) {
      setNameError(checked.error);
      return;
    }
    setNameError(null);
    saveSiteLink(folder, { name: checked.name, ...(link.port === undefined ? {} : { port: link.port }) });
    setLink((current) => ({ ...current, name: checked.name }));
    setDraft(checked.name);
  };

  return (
    <section data-project-site={folder} className="liquid-glass flex flex-col gap-3 rounded-2xl p-4">
      <header className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 truncate text-[13px] font-semibold text-content">{projectName(folder)}</h3>
        <span className="shrink-0 text-[11px] text-content/45">Its link name</span>
      </header>

      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <input
            aria-label={`Link name of ${projectName(folder)}`}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setNameError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") rename();
            }}
            className="h-7 min-w-0 flex-1 rounded-md border border-content/15 bg-transparent px-2 text-[12px] text-content outline-none focus:border-content/35"
          />
          <button type="button" className={BUTTON} disabled={draft.trim().toLowerCase() === link.name} onClick={rename}>
            Save name
          </button>
        </div>
        {nameError ? (
          <p role="alert" data-link-name-error className="text-[11.5px] text-red-400">
            {nameError}
          </p>
        ) : null}
      </div>

      <SitePhaseBody
        phase={phase}
        linkName={link.name}
        lan={lan}
        host={host}
        folder={folder}
        busy={busy}
        onStart={(s) => void start(s)}
        onRestart={(r) => void restartForPhone(r)}
      />
    </section>
  );
}

function SitePhaseBody({
  phase,
  linkName,
  lan,
  host,
  folder,
  busy,
  onStart,
  onRestart,
}: {
  phase: Phase;
  linkName: string;
  lan: string | null;
  host: SiteHost;
  folder: string;
  busy: boolean;
  onStart: (start: SiteStart) => void;
  onRestart: (running: Extract<Phase, { state: "running" }>) => void;
}) {
  if (phase.state === "reading") return <p className="text-[12px] text-content/55">Looking at the project…</p>;
  if (phase.state === "unknown") {
    return (
      <p data-site-unknown className="text-[12px] leading-relaxed text-content/65">
        Watchman does not know how to run a site for this project yet. It looks for a dev, start, preview or serve script
        in package.json, or an index.html in the folder.
      </p>
    );
  }
  if (phase.state === "ready") {
    return (
      <>
        <p className="text-[12px] leading-relaxed text-content/65">
          {phase.start.label}. Watchman runs <code className="rounded bg-black/25 px-1 font-mono">{phase.start.command}</code>{" "}
          in a terminal you can watch.
        </p>
        <div>
          <button type="button" className={PRIMARY} disabled={busy} onClick={() => onStart(phase.start)}>
            Start the site
          </button>
        </div>
      </>
    );
  }
  if (phase.state === "starting") {
    return (
      <p data-site-starting className="text-[12px] text-content/65">
        Starting… the terminal tab shows what it prints. This usually takes a few seconds.
      </p>
    );
  }
  if (phase.state === "failed") {
    return (
      <>
        <p data-site-failed className="text-[12px] leading-relaxed text-content/65">
          Watchman did not see the site say where it runs. Look at its terminal tab for the reason, fix it there, then try
          again.
        </p>
        <div>
          <button type="button" className={BUTTON} disabled={busy} onClick={() => onStart(phase.start)}>
            Try again
          </button>
        </div>
      </>
    );
  }
  return (
    <RunningLinks
      phase={phase}
      name={linkName}
      lan={lan}
      host={host}
      folder={folder}
      busy={busy}
      onRestart={() => onRestart(phase)}
    />
  );
}

function RunningLinks({
  phase,
  name,
  lan,
  host,
  folder,
  busy,
  onRestart,
}: {
  phase: Extract<Phase, { state: "running" }>;
  name: string;
  lan: string | null;
  host: SiteHost;
  folder: string;
  busy: boolean;
  onRestart: () => void;
}) {
  const links = siteLinks({
    name,
    port: phase.port,
    lanAddress: lan,
    network: phase.network,
    networkCommand: phase.start.networkCommand,
  });
  return (
    <>
      <div data-site-local className="flex flex-col gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-content/45">On this computer</span>
        <code className="break-all font-mono text-[12px] text-content">{links.local}</code>
        <div>
          <button type="button" className={PRIMARY} onClick={() => void host.openLink(links.local, folder)}>
            Open in the Watchman Browser
          </button>
        </div>
      </div>
      <div data-site-phone className="flex flex-col gap-1.5 border-t border-stroke pt-3">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-content/45">On your phone, on the same Wi-Fi</span>
        {links.phone && links.phoneReady ? (
          <div className="flex items-center gap-3">
            <QrCode text={links.phone} size={112} label={`QR code for ${links.phone}`} />
            <code className="min-w-0 break-all font-mono text-[12px] text-content">{links.phone}</code>
          </div>
        ) : null}
        <p data-phone-note className="text-[12px] leading-relaxed text-content/65">
          {links.phoneNote}
        </p>
        {links.phone && !links.phoneReady && phase.start.networkCommand ? (
          <div>
            <button type="button" className={BUTTON} disabled={busy} onClick={onRestart}>
              Restart it for my phone
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
