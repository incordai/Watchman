// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { LAYER } from "../../../shared/lib/layers";
import { Check, ChevronRight, LoaderCircle, Lock, MessageSquare, Users, X } from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { projectLabel } from "../../automations/ui/builtin/ProxyEditor";
import { fetchProxyConfig } from "../../memory/model/proxy";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { proxyProjects, type ChatTarget } from "../model/chatTarget";

/** The flyout sits over the menu's edge, as the model picker's does. */
const FLYOUT_OVERLAP = -4;

const ROW =
  "flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-content hover:bg-content/10";

/**
 * The Chat window's + menu: talk to the assistant, or to the proxy about one
 * project. Choosing Proxy opens the list of projects it has a brief for, beside
 * the menu, the way the model picker lists a model's settings.
 */
export function ChatTargetMenu({
  target,
  onChange,
  close,
}: {
  target: ChatTarget;
  onChange: (next: ChatTarget) => void;
  close: () => void;
}) {
  const proxyRow = useRef<HTMLButtonElement>(null);
  const [flyout, setFlyout] = useState(false);
  const [projects, setProjects] = useState<string[] | null>(null);
  const [unread, setUnread] = useState(false);

  useEffect(() => {
    fetchProxyConfig().then(
      (config) => {
        setProjects(proxyProjects(config));
        clearError("chat:proxy-projects");
      },
      (reason: unknown) => {
        setUnread(true);
        reportError("chat:proxy-projects", "Couldn't read the proxy's projects", {
          say: "The list of projects did not load. Try again in a moment.",
          details: reasonText(reason),
        });
      },
    );
  }, []);

  const choose = (next: ChatTarget) => {
    onChange(next);
    close();
  };

  return (
    <>
      <p className="px-2 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-content/40">Talk to</p>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setFlyout(false)}
        onClick={() => choose(null)}
        className={ROW}
      >
        <MessageSquare className="mt-0.5 size-4 shrink-0 text-content/60" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px]">Assistant</span>
          <span className="block truncate text-[11px] leading-4 text-content/45">A plain chat, kept in chat memory</span>
        </span>
        {target === null ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
      </button>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setFlyout(false)}
        onClick={() => choose({ kind: "team" })}
        className={ROW}
      >
        <Users className="mt-0.5 size-4 shrink-0 text-sky-300/80" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px]">Team</span>
          <span className="block truncate text-[11px] leading-4 text-content/45">Your teammates, peer to peer</span>
        </span>
        {target?.kind === "team" ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
      </button>
      <button
        ref={proxyRow}
        type="button"
        aria-haspopup="menu"
        aria-expanded={flyout}
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setFlyout(true)}
        onClick={() => setFlyout((open) => !open)}
        className={`${ROW} ${flyout ? "bg-content/10" : ""}`}
      >
        <Lock className="mt-0.5 size-4 shrink-0 text-amber-300/80" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px]">Proxy</span>
          <span className="block truncate text-[11px] leading-4 text-content/45">
            {target?.kind === "proxy" ? projectLabel(target.project) : "Your stand-in, for one project"}
          </span>
        </span>
        <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-content/45" strokeWidth={1.75} />
      </button>

      {flyout ? (
        <ProxyProjectsFlyout
          anchor={proxyRow}
          target={target}
          projects={projects}
          unread={unread}
          onChoose={choose}
        />
      ) : null}
    </>
  );
}

function ProxyProjectsFlyout({
  anchor,
  target,
  projects,
  unread,
  onChoose,
}: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  target: ChatTarget;
  projects: string[] | null;
  unread: boolean;
  onChoose: (next: ChatTarget) => void;
}) {
  return (
    <Popover
      anchor={anchor}
      side="right"
      gap={FLYOUT_OVERLAP}
      width={240}
      layer={LAYER.submenu}
      role="menu"
      aria-label="Proxy projects"
      data-composer-plus
      className="overflow-y-auto overscroll-none p-1"
    >
      {unread ? (
        <p className="px-2 py-2 text-[12px] leading-snug text-content/50">Projects aren't available right now.</p>
      ) : projects === null ? (
        <p className="flex items-center gap-2 px-2 py-2 text-[12px] text-content/50">
          <LoaderCircle className="size-3.5 animate-spin" />
          Reading projects…
        </p>
      ) : projects.length === 0 ? (
        <p className="px-2 py-2 text-[12px] leading-snug text-content/50">
          No project has a proxy yet. Set one up in Automations › Proxy.
        </p>
      ) : (
        projects.map((project) => {
          const selected = target?.kind === "proxy" && target.project === project;
          return (
            <button
              key={project}
              type="button"
              role="menuitemradio"
              aria-checked={selected}
              title={project}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onChoose({ kind: "proxy", project })}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-content hover:bg-content/5"
            >
              <span className="min-w-0 flex-1 truncate">{projectLabel(project)}</span>
              {selected ? <Check className="size-3.5 shrink-0 text-content/50" strokeWidth={2} /> : null}
            </button>
          );
        })
      )}
    </Popover>
  );
}

/** Beside the +: who this box is talking to, when it is not the assistant. */
export function ChatTargetChip({ target, onClear }: { target: ChatTarget; onClear: () => void }) {
  if (!target) return null;
  const team = target.kind === "team";
  return (
    <span
      data-phone-pill
      tabIndex={0}
      title={team ? "Team chat" : target.project}
      className={`inline-flex h-6 min-w-0 max-w-56 shrink items-center gap-1.5 rounded-md pl-2 pr-1 text-[11.5px] ${
        team ? "bg-sky-300/10 text-sky-200/85" : "bg-amber-300/10 text-amber-200/85"
      }`}
    >
      {team ? <Users className="size-3 shrink-0" /> : <Lock className="size-3 shrink-0" />}
      <span data-phone-pill-label className="min-w-0 truncate">{team ? "Team" : `Proxy · ${projectLabel(target.project)}`}</span>
      <button
        type="button"
        data-phone-pill-chevron
        aria-label="Back to the assistant"
        title="Back to the assistant"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClear}
        className={`grid size-4 shrink-0 place-items-center rounded ${team ? "hover:bg-sky-300/15" : "hover:bg-amber-300/15"}`}
      >
        <X className="size-3" />
      </button>
    </span>
  );
}
