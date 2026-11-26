// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Fragment, useEffect, useState, type ReactNode } from "react";
import {
  fetchClaudeMod,
  setClaudeDelivery,
  switchWorked,
  type ClaudeDelivery,
  type ClaudeModStatus,
  type InstallStep,
} from "../../memory/model/claudeMod";
import { fetchProviders, setProviderHooks, type ProviderHooks } from "../../memory/model/providerHooks";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { ConfirmDialog } from "../../team/ui/parts";
import { Group, Row, Segmented, Toggle } from "./settingsControls";

/** The Claude Code hooks-or-mod row's key among `SwitchSteps` rows; agent rows use the engine's ids. */
const DELIVERY_ROW = "claude-delivery";

/** What one switch changed, line by line, or that it is still running. */
function SwitchStepsList({ steps = [], switching = false }: { steps?: InstallStep[]; switching?: boolean }) {
  return (
    <div className="border-b border-content/5 px-4 py-2.5 text-[12px] last:border-b-0">
      {switching ? (
        <p className="text-content/55">Switching…</p>
      ) : (
        <ul aria-label="What the switch did" className="flex flex-col gap-0.5">
          {steps.map((s) => (
            <li key={s.id} className={s.status === "failed" ? "text-red-400" : "text-content/55"}>
              {s.label}
              {s.status === "skipped" ? " (skipped)" : s.status === "failed" ? " (failed)" : ""}
              {s.detail ? `: ${s.detail}` : ""}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const DELIVERY_OPTIONS: { value: ClaudeDelivery; label: string; confirm: string }[] = [
  {
    value: "mod",
    label: "Incord mod",
    confirm:
      "The Incord mod will run Incord in Claude Code, and the settings.json hooks are taken out. A Claude Code your organisation manages does not run the mod.",
  },
  {
    value: "hooks",
    label: "Settings hooks",
    confirm: "Claude Code will run Incord from its settings.json hooks, and the Incord mod stands down.",
  },
];

/** What the last switch in the card changed, shown under the row it came from. */
type SwitchSteps = { row: string; steps: InstallStep[] };

/** One agent's row: what the engine reports, and the files Incord is wired into. */
function providerDescription(provider: ProviderHooks): string {
  if (!provider.on) {
    return "Off: Incord's memory, rules and guard do not run in this agent, and setup leaves it alone. Its own hooks are untouched.";
  }
  if (!provider.installed) return "Not on this computer. Incord's setup wires it once it is.";
  return provider.wired.length > 0
    ? `Wired in ${provider.wired.join(", ")}.`
    : "On, but no file holds Incord's entries yet; the next setup wires it.";
}

/** The hooks-or-mod row's description: the choice, then the mod's files and each profile's copy. */
function deliveryDescription(status: ClaudeModStatus | null, claudeOff: boolean): string {
  if (claudeOff) {
    return "Turn Claude Code on above to choose between the Incord mod and its settings hooks.";
  }
  const files = status
    ? status.files.current
      ? `Mod files up to date${status.files.version ? ` (v${status.files.version})` : ""}.`
      : "Mod files not yet written by this version; they come with the next setup."
    : "";
  const profiles = (status?.profiles ?? [])
    .map((p) =>
      !p.installed
        ? `${p.profile}: mod not installed.`
        : p.current
          ? `${p.profile}: mod installed${p.version ? ` (v${p.version})` : ""}.`
          : `${p.profile}: an older mod (${p.version ? `v${p.version}` : "unknown"}), updated on the next setup.`,
    )
    .join(" ");
  return `The Incord mod hands Incord's memory to the model whole, without the agent having to ask; the settings hooks pass a long answer on only as a preview. One of the two runs, never both. A Claude Code your organisation manages does not run the mod, so choose the settings hooks there.${
    status ? ` ${files}${profiles ? ` ${profiles}` : ""}` : ""
  }`;
}

/**
 * The engine's word on each agent and on Claude Code's mod, and the switches
 * that change them; one switch runs at a time. Used by `ClaudeDeliverySetting`.
 */
function useAgentConnections() {
  const [status, setStatus] = useState<ClaudeModStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [providers, setProviders] = useState<ProviderHooks[] | null>(null);
  const [providersFailed, setProvidersFailed] = useState(false);
  const [changed, setChanged] = useState<SwitchSteps | null>(null);
  /** The row a switch is running for; one at a time. */
  const [busy, setBusy] = useState<string | null>(null);

  const readClaudeMod = () =>
    fetchClaudeMod()
      .then((next) => {
        setStatus(next);
        setFailed(false);
      })
      .catch(() => setFailed(true));

  useEffect(() => {
    void readClaudeMod();
    fetchProviders()
      .then((next) => {
        setProviders(next);
        setProvidersFailed(false);
      })
      .catch(() => setProvidersFailed(true));
  }, []);

  const choose = async (delivery: ClaudeDelivery) => {
    setBusy(DELIVERY_ROW);
    try {
      const change = await setClaudeDelivery(delivery);
      setStatus(change.status);
      setChanged({ row: DELIVERY_ROW, steps: change.steps });
      setProviders((list) =>
        list?.map((p) => (p.id === "claude" ? { ...p, delivery: change.status.delivery } : p)) ?? null,
      );
      if (switchWorked(change)) clearError("providers:claude-delivery");
      else
        reportError("providers:claude-delivery", "The switch did not fully apply", {
          say: "Some steps did not finish. See the lines under Claude Code in Settings › Providers.",
        });
    } catch (reason) {
      reportError("providers:claude-delivery", "Couldn't switch the Claude Code connection", {
        say: "The Claude Code connection was not switched. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(null);
    }
  };

  const turn = async (provider: ProviderHooks, on: boolean) => {
    setBusy(provider.id);
    const errorKey = `providers:hooks-${provider.id}`;
    try {
      const change = await setProviderHooks(provider.id, on);
      const next = change.provider;
      if (next) setProviders((list) => list?.map((p) => (p.id === next.id ? next : p)) ?? null);
      setChanged({ row: provider.id, steps: change.steps });
      // Claude Code's mod goes and comes with it.
      if (provider.id === "claude") void readClaudeMod();
      if (switchWorked(change)) clearError(errorKey);
      else
        reportError(errorKey, `${provider.label} did not fully switch`, {
          say: `Some steps did not finish. See the lines under ${provider.label} in Settings › Providers.`,
        });
    } catch (reason) {
      reportError(errorKey, `Couldn't turn ${provider.label} ${on ? "on" : "off"}`, {
        say: `${provider.label} was not turned ${on ? "on" : "off"}. Try again in a moment.`,
        details: reasonText(reason),
      });
    } finally {
      setBusy(null);
    }
  };

  return { status, failed, providers, providersFailed, changed, busy, choose, turn };
}

/** Under a row: its switch running, or what the last switch there changed. */
function switchSteps(row: string, busy: string | null, changed: SwitchSteps | null): ReactNode {
  return busy === row ? (
    <SwitchStepsList switching />
  ) : changed?.row === row && changed.steps.length > 0 ? (
    <SwitchStepsList steps={changed.steps} />
  ) : null;
}

/** Turning an agent off disarms Incord's guard for it, so it is asked first. */
function TurnOffDialog({
  provider,
  onCancel,
  onConfirm,
}: {
  provider: ProviderHooks;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <ConfirmDialog
      title={`Turn off ${provider.label}?`}
      body={`Incord's memory, rules and guard stop running in this agent, so nothing guards what it does. Only Incord's own entries are taken out of its files, each file backed up first; its own hooks stay.${
        provider.id === "claude" ? " The Incord mod is taken out too." : ""
      } It stays off across launches until you turn it on here.`}
      confirmLabel="Turn off"
      danger
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

/**
 * How each agent reaches Incord's memory, rules and guard. One row per agent
 * the engine lists (memory/model/providerHooks.ts), in its order, each turned
 * on or off; off asks first, since it disarms the guard for that agent.
 * Claude Code also chooses between the Incord mod (Watchman's default, which
 * the engine's launch setup applies until the owner chooses) and its settings
 * hooks (memory/model/claudeMod.ts),
 * a choice the engine refuses while Claude Code is off. Every switch shows
 * the engine's status after it, with one line per thing it changed. Shown by
 * `ProvidersPage.tsx`.
 */
export function ClaudeDeliverySetting() {
  const { status, failed, providers, providersFailed, changed, busy, choose, turn } =
    useAgentConnections();
  const [asking, setAsking] = useState<ClaudeDelivery | null>(null);
  const [turningOff, setTurningOff] = useState<ProviderHooks | null>(null);

  const claude = providers?.find((p) => p.id === "claude") ?? null;
  // While the engine has said nothing about Claude Code, its own route decides.
  const claudeOff = claude !== null && !claude.on;
  const asked = DELIVERY_OPTIONS.find((option) => option.value === asking);

  const deliveryRow = (
    <>
      <Row
        label="Claude Code runs Incord through"
        description={deliveryDescription(status, claudeOff)}
      >
        {status ? (
          <Segmented
            label="How Claude Code reaches Incord"
            value={status.delivery}
            options={DELIVERY_OPTIONS}
            disabled={claudeOff || busy !== null}
            onChange={(next) => {
              if (next !== status.delivery) setAsking(next);
            }}
          />
        ) : (
          <span className="text-[12px] text-content/45">{failed ? "Not available" : "Checking…"}</span>
        )}
      </Row>
      {switchSteps(DELIVERY_ROW, busy, changed)}
    </>
  );

  return (
    <Group
      id="claude-delivery"
      title="How agents reach Incord"
      description="Whether each agent runs Incord's memory, rules and guard, as Incord reports it."
    >
      {providers ? (
        providers.map((provider) => (
          <Fragment key={provider.id}>
            <Row
              label={provider.label}
              description={provider.on && provider.installed
                ? "Incord's memory, rules and guard run in this agent."
                : providerDescription(provider)}
              status={
                !provider.installed || !provider.on || provider.wired.length > 0
                  ? providerDescription(provider)
                  : undefined
              }
            >
              <Toggle
                label={provider.label}
                on={provider.on}
                disabled={busy !== null}
                onChange={(on) => {
                  if (on) void turn(provider, true);
                  else setTurningOff(provider);
                }}
              />
            </Row>
            {switchSteps(provider.id, busy, changed)}
            {provider.id === "claude" ? deliveryRow : null}
          </Fragment>
        ))
      ) : null}
      {/* Claude Code's own route answers even when the list leaves it out. */}
      {providers && !claude ? deliveryRow : null}
      {!providers ? (
        <>
          {deliveryRow}
          <Row label="Other agents">
            <span className="text-[12px] text-content/45">
              {providersFailed ? "Not available" : "Checking…"}
            </span>
          </Row>
        </>
      ) : null}

      {turningOff ? (
        <TurnOffDialog
          provider={turningOff}
          onCancel={() => setTurningOff(null)}
          onConfirm={() => {
            const provider = turningOff;
            setTurningOff(null);
            void turn(provider, false);
          }}
        />
      ) : null}

      {asked ? (
        <ConfirmDialog
          title={`Switch Claude Code to the ${asked.label}?`}
          body={asked.confirm}
          confirmLabel={`Use the ${asked.label}`}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            void choose(asked.value);
          }}
        />
      ) : null}
    </Group>
  );
}
