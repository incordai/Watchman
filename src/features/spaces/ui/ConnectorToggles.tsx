// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { ToggleSwitch } from "../../automations/ui/ToggleSwitch";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { SECONDARY_BUTTON, Spinner } from "../../team/ui/parts";
import {
  addUse,
  isUsableConnector,
  USABLE_KINDS,
  listConnectors,
  listUses,
  removeUse,
  syncUse,
  type Connector,
  type ConnectorKind,
  type ConnectorMode,
  type ConnectorOwner,
  type ConnectorUse,
  type ConnectorUseKind,
} from "../model/connectors";
import type { Department } from "../model/spaces";
import { CONNECTOR_ICONS } from "./ConnectorDialog";
import { reportExpired } from "./ConnectorsPage";

const WHOLE_COMPANY = "__whole__";
const MODE_OPTIONS = [
  { value: "live", label: "Live" },
  { value: "once", label: "One-time" },
] as const;

export const USE_LABELS: Record<ConnectorUseKind, string> = { memory: "Memory", access: "Use account" };

function ConnectorName({ connector }: { connector: Connector }) {
  const Icon = CONNECTOR_ICONS[connector.kind];
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2 text-[12.5px] text-content">
      <Icon className="size-3.5 shrink-0 text-content/60" strokeWidth={1.75} />
      <span className="truncate">{connector.label}</span>
      {connector.status === "expired" ? <span className="shrink-0 text-[11px] text-amber-400">log-in expired</span> : null}
    </span>
  );
}

function syncText(use: ConnectorUse): string {
  if (use.status === "error") return `Failed${use.error ? `: ${use.error}` : ""}`;
  if (use.status === "syncing") return "Syncing…";
  if (use.status === "never") return "Not synced yet";
  return `${use.itemsSynced} item${use.itemsSynced === 1 ? "" : "s"}${
    use.lastSyncAt ? ` · ${new Date(use.lastSyncAt).toLocaleString()}` : ""
  }`;
}

/**
 * Every connected connector, with a switch per use, for one company or agent.
 * A company turns a connector on to fill its memory (the whole company or one
 * department); an agent also to act through the account. Turning a switch
 * takes effect at once.
 */
function useOwnerConnectorState(
  ownerKind: ConnectorOwner["kind"],
  ownerId: string,
  ownerName: string,
) {
  const [connectors, setConnectors] = useState<Connector[] | null>(null);
  const [uses, setUses] = useState<ConnectorUse[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const listKey = `connector-uses:list:${ownerId}`;

  const load = useCallback(async () => {
    try {
      const [all, mine] = await Promise.all([listConnectors(), listUses({ kind: ownerKind, id: ownerId })]);
      setConnectors(all.filter(isUsableConnector));
      setUses(mine);
      setFailed(false);
      clearError(listKey);
      reportExpired(all);
    } catch (reason) {
      setConnectors([]);
      setFailed(true);
      reportError(listKey, `Couldn't load ${ownerName}'s connectors`, {
        say: "The connectors could not be loaded. Check that Incord is running, then try again.",
        details: reasonText(reason),
      });
    }
  }, [ownerKind, ownerId, ownerName, listKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, title: string, work: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await work();
      clearError(`connector-uses:action:${key}`);
    } catch (reason) {
      reportError(`connector-uses:action:${key}`, title, {
        say: "That change was not made. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(null);
      void load();
    }
  };

  return { connectors, uses, failed, busy, run };
}

function ConnectorInUseRow({
  c,
  ownerName,
  departments,
  useKinds,
  memory,
  picked,
  busy,
  useOf,
  onChangeChoice,
  onSync,
  onTurnOn,
  onTurnOff,
}: {
  c: Connector;
  ownerName: string;
  departments: readonly Department[];
  useKinds: readonly ConnectorUseKind[];
  memory: ConnectorUse | undefined;
  picked: { departmentId: string; mode: ConnectorMode };
  busy: string | null;
  useOf: (kind: ConnectorUseKind) => ConnectorUse | undefined;
  onChangeChoice: (next: { departmentId: string; mode: ConnectorMode }) => void;
  onSync: (memoryId: string) => void;
  onTurnOn: (kind: ConnectorUseKind, next: { departmentId: string; mode: ConnectorMode }) => void;
  onTurnOff: (kind: ConnectorUseKind) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
      <ConnectorName connector={c} />
      {useKinds.includes("memory") ? (
        <>
          {departments.length ? (
            <SearchableSelect
              variant="pill"
              searchable={departments.length > 8}
              align="end"
              label={`Where ${c.label} saves`}
              value={picked.departmentId || WHOLE_COMPANY}
              options={[
                { value: WHOLE_COMPANY, label: "Whole company" },
                ...departments.map((d) => ({ value: d.id, label: d.name })),
              ]}
              onChange={(next) => onChangeChoice({ ...picked, departmentId: next === WHOLE_COMPANY ? "" : next })}
              disabled={busy !== null}
            />
          ) : null}
          <SearchableSelect
            variant="pill"
            searchable={false}
            align="end"
            label={`How ${c.label} syncs`}
            value={picked.mode}
            options={MODE_OPTIONS}
            onChange={(next) => onChangeChoice({ ...picked, mode: next as ConnectorMode })}
            disabled={busy !== null}
          />
          {memory ? (
            <button
              type="button"
              title={`Sync now — ${syncText(memory)}`}
              aria-label={`Sync ${c.label} now`}
              disabled={busy !== null || memory.status === "syncing"}
              onClick={() => onSync(memory.id)}
              className="grid size-7 place-items-center rounded-md text-content/55 hover:bg-content/10 hover:text-content disabled:opacity-40"
            >
              <RefreshCw className="size-3.5" />
            </button>
          ) : null}
        </>
      ) : null}
      {useKinds.map((kind) => {
        const on = !!useOf(kind);
        return (
          <label key={kind} className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-content/60">
            {useKinds.length > 1 ? USE_LABELS[kind] : null}
            <ToggleSwitch
              compact
              label={`${USE_LABELS[kind]}: ${c.label} for ${ownerName}`}
              on={on}
              disabled={busy !== null}
              onChange={(next) =>
                next
                  ? onTurnOn(kind, kind === "memory" ? picked : { departmentId: "", mode: "live" })
                  : onTurnOff(kind)
              }
            />
          </label>
        );
      })}
      {memory ? <p className="w-full pl-5.5 text-[11px] text-content/40">{syncText(memory)}</p> : null}
    </div>
  );
}

function ConnectorAddToolbar({
  connectors,
  ownerName,
  onAddKind,
  onOpenConnectors,
}: {
  connectors: Connector[];
  ownerName: string;
  onAddKind: (kind: ConnectorKind) => void;
  onOpenConnectors?: () => void;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <ConnectorSelect
          connectors={connectors}
          value=""
          onChange={onAddKind}
          label={`Add a connector to ${ownerName}`}
          placeholder="Add a connector…"
        />
      </div>
      {onOpenConnectors ? (
        <button type="button" className={SECONDARY_BUTTON} onClick={onOpenConnectors}>
          Connect more
        </button>
      ) : null}
    </div>
  );
}

export function ConnectorToggles({
  owner,
  ownerName,
  departments = [],
  useKinds,
  onOpenConnectors,
}: {
  owner: Pick<ConnectorOwner, "kind" | "id">;
  ownerName: string;
  departments?: readonly Department[];
  useKinds: readonly ConnectorUseKind[];
  onOpenConnectors?: () => void;
}) {
  const { connectors, uses, failed, busy, run } = useOwnerConnectorState(owner.kind, owner.id, ownerName);
  const [pending, setPending] = useState<Record<string, { departmentId: string; mode: ConnectorMode }>>({});

  const useOf = (connectorId: string, kind: ConnectorUseKind) =>
    uses.find((u) => u.connectorId === connectorId && u.use === kind);

  const choice = (c: Connector) => {
    const current = useOf(c.id, "memory");
    return current
      ? { departmentId: current.departmentId ?? "", mode: current.mode }
      : pending[c.id] ?? { departmentId: "", mode: "live" as ConnectorMode };
  };

  const turnOn = (c: Connector, kind: ConnectorUseKind, next: { departmentId: string; mode: ConnectorMode }) =>
    run(`${c.id}:${kind}`, `Couldn't turn on ${c.label} for ${ownerName}`, async () => {
      const current = useOf(c.id, kind);
      if (current) await removeUse(current.id);
      await addUse(
        c.id,
        { kind: owner.kind, id: owner.id, ...(next.departmentId ? { departmentId: next.departmentId } : {}) },
        kind,
        next.mode,
      );
    });

  const turnOff = (c: Connector, kind: ConnectorUseKind) => {
    const current = useOf(c.id, kind);
    if (!current) return;
    void run(`${c.id}:${kind}`, `Couldn't turn off ${c.label} for ${ownerName}`, () => removeUse(current.id));
  };

  const changeChoice = (c: Connector, next: { departmentId: string; mode: ConnectorMode }) => {
    setPending((prev) => ({ ...prev, [c.id]: next }));
    if (useOf(c.id, "memory")) void turnOn(c, "memory", next);
  };

  if (connectors === null) {
    return (
      <div className="px-4 py-3">
        <Spinner label="Reading connectors…" />
      </div>
    );
  }
  const inUse = connectors.filter((c) => uses.some((u) => u.connectorId === c.id));

  const addKind = (kind: ConnectorKind) =>
    run(`add:${kind}`, `Couldn't turn on ${kind} for ${ownerName}`, async () => {
      for (const c of connectors.filter((x) => x.kind === kind && !inUse.includes(x))) {
        for (const use of useKinds) {
          await addUse(c.id, { kind: owner.kind, id: owner.id }, use, "live");
        }
      }
    });

  return (
    <div className="divide-y divide-content/5">
      <ConnectorAddToolbar
        connectors={connectors}
        ownerName={ownerName}
        onAddKind={(kind) => void addKind(kind)}
        onOpenConnectors={onOpenConnectors}
      />
      {failed ? <div className="px-4 py-2.5 text-[12px] text-content/45">Connectors are not available right now.</div> : null}
      {!failed && !inUse.length ? (
        <div className="px-4 py-2.5 text-[12px] text-content/45">No connector in use yet.</div>
      ) : null}
      {inUse.map((c) => (
        <ConnectorInUseRow
          key={c.id}
          c={c}
          ownerName={ownerName}
          departments={departments}
          useKinds={useKinds}
          memory={useOf(c.id, "memory")}
          picked={choice(c)}
          busy={busy}
          useOf={(kind) => useOf(c.id, kind)}
          onChangeChoice={(next) => changeChoice(c, next)}
          onSync={(memoryId) => void run(`${c.id}:sync`, `Couldn't sync ${c.label}`, () => syncUse(memoryId))}
          onTurnOn={(kind, next) => void turnOn(c, kind, next)}
          onTurnOff={(kind) => turnOff(c, kind)}
        />
      ))}
    </div>
  );
}

/** Every connector kind, and whether any account of it is connected; loaded once per mount. */
export function useConnectedKinds(): { connectors: Connector[] | null; failed: boolean } {
  const [connectors, setConnectors] = useState<Connector[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    listConnectors()
      .then((list) => {
        if (!live) return;
        setConnectors(list);
        clearError("connectors:list");
      })
      .catch((reason) => {
        if (!live) return;
        setConnectors([]);
        setFailed(true);
        reportError("connectors:list", "Couldn't load connectors", {
          say: "Your connectors could not be loaded. Check that Incord is running, then try again.",
          details: reasonText(reason),
        });
      });
    return () => {
      live = false;
    };
  }, []);
  return { connectors, failed };
}

/**
 * The one connector picker used for agents and companies: every connector
 * kind, marked Connected or Not connected. A kind with nothing connected can
 * be seen but not chosen.
 */
export function ConnectorSelect({
  connectors,
  value,
  onChange,
  label,
  placeholder,
}: {
  connectors: readonly Connector[] | null;
  value: ConnectorKind | "";
  onChange: (kind: ConnectorKind) => void;
  label: string;
  placeholder: string;
}) {
  return (
    <SearchableSelect
      label={label}
      searchable={USABLE_KINDS.length > 8}
      placeholder={connectors === null ? "Reading connectors…" : placeholder}
      disabled={connectors === null}
      value={value}
      options={USABLE_KINDS.map((kind) => {
        const count = (connectors ?? []).filter((c) => c.kind === kind.id).length;
        return {
          value: kind.id,
          label: kind.label,
          icon: CONNECTOR_ICONS[kind.id],
          disabled: count === 0,
          note: count === 0 ? "Not connected" : count === 1 ? "Connected" : `${count} connected`,
        };
      })}
      onChange={(next) => onChange(next as ConnectorKind)}
    />
  );
}

/** For something not made yet (a new company or agent): which connectors to turn on, applied once it exists. */
export type ConnectorPicks = Record<string, { memory: boolean; access: boolean }>;

/** Every connected account of one kind, turned on for the given uses. */
export function picksForKind(
  connectors: readonly Connector[] | null,
  kind: ConnectorKind | "",
  uses: { memory: boolean; access: boolean },
): ConnectorPicks {
  if (!kind || !connectors) return {};
  return Object.fromEntries(connectors.filter((c) => c.kind === kind).map((c) => [c.id, uses]));
}

/**
 * Turns on, for a company or agent that was just made, the connectors picked
 * while making it — Live, into the whole of it. A failure is said in a card.
 */
export async function applyConnectorPicks(
  owner: Pick<ConnectorOwner, "kind" | "id">,
  ownerName: string,
  picks: ConnectorPicks,
): Promise<void> {
  const wanted = Object.entries(picks).flatMap(([connectorId, pick]) =>
    (["memory", "access"] as const).filter((kind) => pick[kind]).map((kind) => ({ connectorId, kind })),
  );
  const results = await Promise.allSettled(
    wanted.map(({ connectorId, kind }) => addUse(connectorId, owner, kind, "live")),
  );
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) {
    reportError(`connector-uses:new:${owner.id}`, `Couldn't turn on connectors for ${ownerName}`, {
      say: "Some connectors were not turned on. Open the connectors list and try again.",
      details: reasonText(failed.reason),
    });
  }
}
