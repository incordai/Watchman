// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { Mail } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { PrivateText, SecretInput } from "../../../shared/ui/PrivateText";
import { ToggleSwitch } from "../../automations/ui/ToggleSwitch";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { Card, DANGER_BUTTON, INPUT, Notice, PRIMARY_BUTTON, Row, SECONDARY_BUTTON } from "../../team/ui/parts";
import {
  AGENT_ROLE_LABELS,
  AGENT_ROLES,
  addressesOf,
  addressesProblem,
  chooseMailService,
  saveAddresses,
  serviceDomain,
  testBuiltIn,
  type MailService,
  type OwnerAddress,
} from "../model/agentMail";

const ERROR_KEY = "agent-mail";

/**
 * Settings › Connectors › Email for agents: the two built-in services, which keep no connector (mail.tm, free internet
 * inboxes; this machine's mail server, for the owner's own apps), each with a Test that makes one real call. A mail server or
 * Resend is added as a connector ("Email for agents" in the connector dialog) and listed, tested and removed with the others;
 * its row there carries `AgentMailRowActions`.
 */
export function AgentMailCard({ chosen, onChosen }: { chosen: string; onChosen: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const test = async (id: "mailtm" | "local") => {
    setBusy(id);
    setResult(null);
    try {
      setResult(await testBuiltIn(id));
      clearError(`${ERROR_KEY}:test`);
    } catch (reason) {
      reportError(`${ERROR_KEY}:test`, "Couldn't run the test", { say: "Try again in a moment.", details: reasonText(reason) });
    } finally {
      setBusy(null);
    }
  };

  const testButton = (id: "mailtm" | "local") => (
    <button type="button" className={SECONDARY_BUTTON} disabled={busy !== null} onClick={() => void test(id)}>
      {busy === id ? "Testing…" : "Test"}
    </button>
  );

  return (
    <div className="space-y-3">
      {result ? <Notice tone={result.ok ? "ok" : "warn"}>{result.message}</Notice> : null}
      <Card
        title="Email for agents"
        description="Where an agent's test inboxes are made when it needs a real address. To use your own mail server or Resend, add an Email for agents connector above. Agents never send mail: a reply is a draft you send."
      >
        <Row
          label={
            <span className="inline-flex items-center gap-2">
              <Mail className="size-3.5 text-content/60" strokeWidth={1.75} />
              mail.tm
            </span>
          }
          description="Free inboxes on the internet, no setup. Anyone can write to them: never send a secret there."
        >
          <UseForAgents id="" chosen={chosen} onChosen={onChosen} />
          {testButton("mailtm")}
        </Row>
        <Row
          label={
            <span className="inline-flex items-center gap-2">
              <Mail className="size-3.5 text-content/60" strokeWidth={1.75} />
              This machine
            </span>
          }
          description="A mail server on this computer for testing your own apps. Nothing leaves it. Agents choose it themselves."
        >
          {testButton("local")}
        </Row>
      </Card>
    </div>
  );
}

/** "Use for agents", or "Agents use this" when it is the chosen service ("" is mail.tm). */
function UseForAgents({ id, chosen, onChosen }: { id: string; chosen: string; onChosen: () => void }) {
  const [busy, setBusy] = useState(false);
  if (chosen === id) return <span className="text-[12px] text-emerald-400">Agents use this</span>;
  return (
    <button
      type="button"
      className={SECONDARY_BUTTON}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        chooseMailService(id)
          .then(() => clearError(`${ERROR_KEY}:choose`))
          .catch((reason: unknown) =>
            reportError(`${ERROR_KEY}:choose`, "Couldn't change the service", { say: "Agents keep the one they had. Try again in a moment.", details: reasonText(reason) }),
          )
          .finally(() => {
            setBusy(false);
            onChosen();
          });
      }}
    >
      Use for agents
    </button>
  );
}

/** The buttons an "Email for agents" connector's row adds to the connectors list: use it for agents, and its addresses. */
export function AgentMailRowActions({ service, chosen, onChanged }: { service: MailService; chosen: string; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <UseForAgents id={service.id} chosen={chosen} onChosen={onChanged} />
      <button type="button" className={SECONDARY_BUTTON} onClick={() => setEditing(true)}>
        Addresses
      </button>
      {editing ? <AddressesDialog service={service} onClose={() => setEditing(false)} onSaved={onChanged} /> : null}
    </>
  );
}

/** What an "Email for agents" row says under its name. */
export function agentMailDescription(service: MailService): string {
  const addresses = addressesOf(service).map((a) => a.address);
  const base =
    service.auth === "resend"
      ? "Inboxes are new addresses on your receiving domain. Resend keeps received mail for 30 days: removing an inbox only forgets its address. Received mail counts toward Resend's daily limit."
      : "Inboxes are + addresses of your mailbox (you+tag@…). Removing an inbox removes its messages.";
  return addresses.length ? `${base} Your addresses: ${addresses.join(", ")}.` : base;
}

function AddressesDialog({ service, onClose, onSaved }: { service: MailService; onClose: () => void; onSaved: () => void }) {
  const domain = serviceDomain(service);
  const [rows, setRows] = useState<OwnerAddress[]>(() => addressesOf(service));
  const [busy, setBusy] = useState(false);
  const problem = addressesProblem(rows, domain);

  const update = (at: number, change: Partial<OwnerAddress>) => setRows((all) => all.map((row, i) => (i === at ? { ...row, ...change } : row)));
  const toggle = (at: number, role: (typeof AGENT_ROLES)[number], what: "read" | "reply", on: boolean) =>
    setRows((all) =>
      all.map((row, i) => {
        if (i !== at) return row;
        const now = row.access[role] ?? { read: false, reply: false };
        return { ...row, access: { ...row.access, [role]: { ...now, [what]: on } } };
      }),
    );

  const save = async () => {
    if (problem) return;
    setBusy(true);
    try {
      await saveAddresses(service.id, rows);
      clearError(`${ERROR_KEY}:addresses`);
      onSaved();
      onClose();
    } catch (reason) {
      reportError(`${ERROR_KEY}:addresses`, "Couldn't save the addresses", { say: "They were not saved. Try again in a moment.", details: reasonText(reason) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Addresses"
      description="Your own addresses, like info@ and support@. Every switch starts off. An agent that may reply only writes drafts: you send them."
      size="md"
      fitViewport
      onClose={onClose}
    >
      <div className="space-y-3 px-5 pb-5">
        {domain ? (
          <div className="flex items-center gap-1.5 text-[12px] text-content/60">
            <span>Domain:</span>
            <PrivateText value={domain} label="domain" showEye />
          </div>
        ) : null}
        {rows.length === 0 ? <p className="text-[12px] text-content/50">No addresses yet.</p> : null}
        {rows.map((row, at) => (
          <div key={at} className="space-y-2 rounded-lg border border-content/10 p-3">
            <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
              <SecretInput
                aria-label="Address"
                revealedType="email"
                alwaysMask={false}
                revealLabel="email address"
                value={row.address}
                onChange={(e) => update(at, { address: e.target.value })}
                placeholder="support@example.com"
                className={INPUT}
                spellCheck={false}
              />
              <SecretInput
                aria-label="Display name"
                alwaysMask={false}
                revealLabel="display name"
                value={row.name}
                onChange={(e) => update(at, { name: e.target.value })}
                placeholder="Display name"
                className={INPUT}
              />
              <button type="button" className={DANGER_BUTTON} onClick={() => setRows((all) => all.filter((_, i) => i !== at))}>
                Remove
              </button>
            </div>
            <table className="w-full text-[12px] text-content/70">
              <thead>
                <tr className="text-left text-content/45">
                  <th className="py-1 font-normal">Agent</th>
                  <th className="py-1 font-normal">Can read</th>
                  <th className="py-1 font-normal">Can reply (as a draft)</th>
                </tr>
              </thead>
              <tbody>
                {AGENT_ROLES.map((role) => (
                  <tr key={role}>
                    <td className="py-0.5">{AGENT_ROLE_LABELS[role]}</td>
                    {(["read", "reply"] as const).map((what) => (
                      <td key={what} className="py-0.5">
                        <ToggleSwitch
                          compact
                          label={`${AGENT_ROLE_LABELS[role]} ${what === "read" ? "can read" : "can reply"} ${row.address}`}
                          on={row.access[role]?.[what] === true}
                          onChange={(on) => toggle(at, role, what, on)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        <div className="flex items-center justify-between gap-2">
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setRows((all) => [...all, { address: "", name: "", access: {} }])}>
            Add address
          </button>
          <div className="flex items-center gap-2">
            {problem ? <span className="text-[11.5px] text-content/45">{problem}</span> : null}
            <button type="button" className={PRIMARY_BUTTON} disabled={busy || !!problem} onClick={() => void save()}>
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
