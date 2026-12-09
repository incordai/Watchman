// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { isWebClient } from "../../../platform/web/mode";
import { PrivateText } from "../../../shared/ui/PrivateText";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import {
  Block,
  Card,
  ConfirmDialog,
  DANGER_BUTTON,
  Notice,
  PRIMARY_BUTTON,
  Row,
  SECONDARY_BUTTON,
  Spinner,
  type PendingConfirm,
} from "../../team/ui/parts";
import { isSocialSite, listConnectors, removeConnector, testConnector, type Connector } from "../model/connectors";
import { forgetSocialLogin, openSocialLogin, preferredLoginBrowser } from "../model/socialLogin";
import { chosenMailService } from "../model/agentMail";
import { AgentMailCard, AgentMailRowActions, agentMailDescription } from "./AgentMailCard";
import { CONNECTOR_ICONS, ConnectorDialog } from "./ConnectorDialog";
import { CloudOAuthAndWhatsAppCard } from "./CloudOAuthAndWhatsAppCard";
import { SettingsTabs } from "../../settings/ui/settingsControls";
import { GithubConnect } from "../../automations/ui/builtin/GithubConnect";

const siteOf = (c: Connector) => (isSocialSite(c.kind) ? c.kind : null);

/** Says an expired log-in once as a card, and clears it when the log-in works again. */
export function reportExpired(connectors: readonly Connector[]) {
  for (const c of connectors) {
    const key = `connectors:expired:${c.id}`;
    if (c.status === "expired") {
      reportError(key, `${c.label}: log in again`, {
        say: "Its saved log-in ran out. Open Settings › Connectors and log in again.",
      });
    } else {
      clearError(key);
    }
  }
}

function connectorStatusNode(c: Connector) {
  if (c.status === "expired") return <span className="text-amber-400">Log-in expired — log in again to keep it working</span>;
  if (c.status === "error") return <span className="text-amber-400">Not working{c.error ? `: ${c.error}` : ""}</span>;
  if (c.kind === "agent_mail") return <PrivateText value={agentMailDescription(c)} label="connector account" showEye />;
  return "Connected";
}

function ConnectorRowItem({
  c,
  busy,
  chosenMail,
  onReload,
  onAct,
  onNote,
  onConfirm,
}: {
  c: Connector;
  busy: string | null;
  chosenMail: string;
  onReload: () => void;
  onAct: (c: Connector, title: string, run: () => Promise<unknown>) => Promise<void>;
  onNote: (note: string) => void;
  onConfirm: (pending: PendingConfirm) => void;
}) {
  const Icon = CONNECTOR_ICONS[c.kind];
  const site = siteOf(c);
  const rowBusy = busy === c.id;
  return (
    <Row
      label={
        <span className="inline-flex min-w-0 items-center gap-2">
          <Icon className="size-3.5 shrink-0 text-content/60" strokeWidth={1.75} />
          <PrivateText value={c.label} label="connector account" showEye />
        </span>
      }
      description={connectorStatusNode(c)}
    >
      <div className="flex flex-wrap gap-2">
        {c.kind === "agent_mail" ? <AgentMailRowActions service={c} chosen={chosenMail} onChanged={onReload} /> : null}
        {site && c.profile && !isWebClient() ? (
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={rowBusy}
            onClick={() => void onAct(c, "Couldn't open the log-in window", () => openSocialLogin(site, c.profile, preferredLoginBrowser()))}
          >
            {c.status === "expired" ? "Log in again" : "Open log-in"}
          </button>
        ) : null}
        <button
          type="button"
          className={SECONDARY_BUTTON}
          disabled={rowBusy}
          onClick={() =>
            void onAct(c, `Couldn't test ${c.label}`, async () => {
              const result = await testConnector(c.id);
              if (!result.ok) throw new Error(result.message || "It could not be reached.");
              onNote(result.message || `${c.label} works.`);
            })
          }
        >
          {rowBusy ? "Working…" : "Test"}
        </button>
        <button
          type="button"
          className={DANGER_BUTTON}
          disabled={rowBusy}
          onClick={() =>
            onConfirm({
              title: `Remove "${c.label}"?`,
              body: "Every company and agent using it stops, and its saved sign-in is deleted from this machine. What it already added to memory stays.",
              confirmLabel: "Remove",
              danger: true,
              run: () =>
                void onAct(c, `Couldn't remove ${c.label}`, async () => {
                  await removeConnector(c.id);
                  clearError(`connectors:expired:${c.id}`);
                  if (site && c.profile) await forgetSocialLogin(site, c.profile);
                }),
            })
          }
        >
          Remove
        </button>
      </div>
    </Row>
  );
}

const CONNECTORS_DESC =
  "Sign in to a database, mailbox, GitHub, X, Reddit or LinkedIn once. Companies and agents then use a connector, and Research can read through the ones Settings › Research picks. Secrets stay in your system's credential store and sessions in their log-in windows, on this machine.";

function ConnectorsListCard({
  connectors,
  failed,
  busy,
  chosenMail,
  onAdd,
  onReload,
  onAct,
  onNote,
  onConfirm,
}: {
  connectors: Connector[] | null;
  failed: boolean;
  busy: string | null;
  chosenMail: string;
  onAdd: () => void;
  onReload: () => void;
  onAct: (c: Connector, title: string, run: () => Promise<unknown>) => Promise<void>;
  onNote: (note: string) => void;
  onConfirm: (pending: PendingConfirm) => void;
}) {
  return (
    <Card
      title="Connectors"
      description={CONNECTORS_DESC}
      action={
        <button type="button" className={PRIMARY_BUTTON} onClick={onAdd}>
          Add connector
        </button>
      }
    >
      {connectors === null ? (
        <Block>
          <Spinner label="Reading connectors…" />
        </Block>
      ) : failed ? (
        <Block>
          <span className="text-[12px] text-content/45">Not available</span>
        </Block>
      ) : connectors.length === 0 ? (
        <Block>
          <span className="text-[12px] text-content/45">No connectors yet.</span>
        </Block>
      ) : (
        connectors.map((c) => (
          <ConnectorRowItem
            key={c.id}
            c={c}
            busy={busy}
            chosenMail={chosenMail}
            onReload={onReload}
            onAct={onAct}
            onNote={onNote}
            onConfirm={onConfirm}
          />
        ))
      )}
    </Card>
  );
}

/**
 * Settings › Connectors: every signed-in account and source, set up once and
 * shared. Companies use them to fill their memory; agents use them to reach
 * the account.
 */
export function ConnectorsPage() {
  const [connectors, setConnectors] = useState<Connector[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  /** The "Email for agents" service agents use: a connector's id, or "" for the built-in mail.tm. */
  const [chosenMail, setChosenMail] = useState("");

  const load = useCallback(async () => {
    try {
      const list = await listConnectors();
      setConnectors(list);
      if (list.some((c) => c.kind === "agent_mail")) setChosenMail(await chosenMailService().catch(() => ""));
      else setChosenMail("");
      setFailed(false);
      clearError("connectors:list");
      reportExpired(list);
    } catch (reason) {
      setConnectors([]);
      setFailed(true);
      reportError("connectors:list", "Couldn't load connectors", {
        say: "Your connectors could not be loaded. Check that Incord is running, then try again.",
        details: reasonText(reason),
      });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (c: Connector, title: string, run: () => Promise<unknown>) => {
    setBusy(c.id);
    try {
      await run();
      clearError(`connectors:action:${c.id}`);
    } catch (reason) {
      reportError(`connectors:action:${c.id}`, title, {
        say: "That change was not made. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setBusy(null);
      void load();
    }
  };

  return (
    <div className="space-y-5">
      {note ? <Notice tone="ok">{note}</Notice> : null}
      <SettingsTabs
        label="Connector sections"
        tabs={[
          {
            id: "connectors",
            label: "Connectors",
            description: CONNECTORS_DESC,
            content: (
              <div className="space-y-4">
                <CloudOAuthAndWhatsAppCard />
                <GithubConnect />
                <ConnectorsListCard
                  connectors={connectors}
                  failed={failed}
                  busy={busy}
                  chosenMail={chosenMail}
                  onAdd={() => setAdding(true)}
                  onReload={() => void load()}
                  onAct={act}
                  onNote={setNote}
                  onConfirm={setConfirm}
                />
              </div>
            ),
          },
          {
            id: "agent-mail",
            label: "Mail",
            description: "Email address used by your agents.",
            content: <AgentMailCard chosen={chosenMail} onChosen={() => void load()} />,
          },
        ]}
      />

      {adding ? <ConnectorDialog onClose={() => setAdding(false)} onAdded={() => void load()} /> : null}
      {confirm ? (
        <ConfirmDialog
          {...confirm}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            confirm.run();
          }}
        />
      ) : null}
    </div>
  );
}
