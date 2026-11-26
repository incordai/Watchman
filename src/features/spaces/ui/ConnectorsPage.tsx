// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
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
import { forgetSocialLogin, openSocialLogin } from "../model/socialLogin";
import { chosenMailService } from "../model/agentMail";
import { AgentMailCard, AgentMailRowActions, agentMailDescription } from "./AgentMailCard";
import { CONNECTOR_ICONS, ConnectorDialog } from "./ConnectorDialog";
import { SettingsTabs } from "../../settings/ui/settingsControls";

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
            description: "Sign in to a database, mailbox, GitHub, X, Reddit or LinkedIn once. Companies and agents then use a connector, and Research can read through the ones Settings › Research picks. Secrets stay in your system's credential store and sessions in their log-in windows, on this machine.",
            content: (
              <Card
                title="Connectors"
                description="Sign in to a database, mailbox, GitHub, X, Reddit or LinkedIn once. Companies and agents then use a connector, and Research can read through the ones Settings › Research picks. Secrets stay in your system's credential store and sessions in their log-in windows, on this machine."
                action={
                  <button type="button" className={PRIMARY_BUTTON} onClick={() => setAdding(true)}>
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
                  connectors.map((c) => {
                    const Icon = CONNECTOR_ICONS[c.kind];
                    const site = siteOf(c);
                    return (
                      <Row
                        key={c.id}
                        label={
                          <span className="inline-flex items-center gap-2">
                            <Icon className="size-3.5 text-content/60" strokeWidth={1.75} />
                            {c.label}
                          </span>
                        }
                        description={
                          c.status === "expired" ? (
                            <span className="text-amber-400">Log-in expired — log in again to keep it working</span>
                          ) : c.status === "error" ? (
                            <span className="text-amber-400">Not working{c.error ? `: ${c.error}` : ""}</span>
                          ) : c.kind === "agent_mail" ? (
                            agentMailDescription(c)
                          ) : (
                            "Connected"
                          )
                        }
                      >
                        <div className="flex gap-2">
                          {c.kind === "agent_mail" ? <AgentMailRowActions service={c} chosen={chosenMail} onChanged={() => void load()} /> : null}
                          {site && c.profile ? (
                            <button
                              type="button"
                              className={SECONDARY_BUTTON}
                              disabled={busy === c.id}
                              onClick={() => void act(c, `Couldn't open the log-in window`, () => openSocialLogin(site, c.profile))}
                            >
                              {c.status === "expired" ? "Log in again" : "Open log-in"}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className={SECONDARY_BUTTON}
                            disabled={busy === c.id}
                            onClick={() =>
                              void act(c, `Couldn't test ${c.label}`, async () => {
                                const result = await testConnector(c.id);
                                if (!result.ok) throw new Error(result.message || "It could not be reached.");
                                setNote(result.message || `${c.label} works.`);
                              })
                            }
                          >
                            {busy === c.id ? "Working…" : "Test"}
                          </button>
                          <button
                            type="button"
                            className={DANGER_BUTTON}
                            disabled={busy === c.id}
                            onClick={() =>
                              setConfirm({
                                title: `Remove "${c.label}"?`,
                                body: "Every company and agent using it stops, and its saved sign-in is deleted from this machine. What it already added to memory stays.",
                                confirmLabel: "Remove",
                                danger: true,
                                run: () =>
                                  void act(c, `Couldn't remove ${c.label}`, async () => {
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
                  })
                )}
              </Card>
            ),
          },
          {
            id: "agent-mail",
            label: "Email for agents",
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
