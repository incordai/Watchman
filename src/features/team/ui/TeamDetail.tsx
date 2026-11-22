// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { Modal } from "../../../shared/ui/Modal";
import { Badge } from "../../memory/ui/settingsList";
import { Switch } from "../../memory/ui/Switch";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import {
  addMember,
  bindFolder,
  createInvite,
  createOwnerInvite,
  deleteTeam,
  errorText,
  fetchMembers,
  fetchOwnerKey,
  makeBundle,
  removeMember,
  revealTeamKey,
  rotateTeamKey,
  setGrants,
  setMemberRole,
  setOwnerChannel,
  unbindFolder,
  type Binding,
  type Team,
  type TeamMember,
} from "../model/teamEngine";
import { FolderPicker } from "./FolderPicker";
import { MergePanel } from "./MergePanel";
import {
  Block,
  Card,
  ConfirmDialog,
  DANGER_BUTTON,
  INPUT,
  Notice,
  PRIMARY_BUTTON,
  Row,
  SECONDARY_BUTTON,
  SecretBox,
  type PendingConfirm,
} from "./parts";
import { TeamDevices } from "./TeamDevices";

const P2P_HINT = " — is the local memory service running with MEMORY_P2P_ENABLED?";

/**
 * One team, opened: who is in it, how to bring someone in, and how this
 * machine syncs it. Owner-only controls appear only for the owner; the engine
 * refuses them for anyone else regardless.
 */
export function TeamDetail({
  team,
  binding,
  bound,
  bindings,
  memberId,
  p2pOff,
  pastedKey,
  decisionsPinned,
  onClose,
  onChanged,
}: {
  /** The owner channel still names this team (the old way approvals travelled). */
  decisionsPinned: boolean;
  team: Team;
  binding: Binding | undefined;
  bound: boolean;
  /** Every team this machine syncs — unpinning decisions clears them all. */
  bindings: Binding[];
  memberId: string;
  p2pOff: boolean;
  /** A team key that arrived inside an invitation, ready for the bind. */
  pastedKey: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const owner = team.role === "owner";
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [membersFailed, setMembersFailed] = useState(false);
  const [msg, setMsgState] = useState({ text: "", bad: false });
  const setMsg = (text: string, bad = false) => setMsgState({ text, bad });
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

  const [invite, setInvite] = useState("");
  const [ownerCode, setOwnerCode] = useState("");
  const [email, setEmail] = useState("");
  const [folder, setFolder] = useState("");
  const [joinKey, setJoinKey] = useState(pastedKey);
  const [setKey, setSetKey] = useState("");
  const [revealed, setRevealed] = useState("");

  const loadMembers = useCallback(() => {
    fetchMembers(team.id).then(
      (list) => {
        setMembers(list);
        setMembersFailed(false);
        clearError(`team:members:${team.id}`);
      },
      (reason: unknown) => {
        setMembersFailed(true);
        reportError(`team:members:${team.id}`, "Couldn't read the members", {
          say: "The team's members could not be loaded. Try again in a moment.",
          details: errorText(reason),
        });
      },
    );
  }, [team.id]);
  useEffect(loadMembers, [loadMembers]);

  /** Runs one action: its failure goes to a card under `failKey`, titled `failTitle`, with the engine's own words. */
  const act = async (
    failKey: string,
    failTitle: string,
    action: () => Promise<string | void>,
    hintP2p = false,
  ) => {
    setBusy(true);
    setMsg("");
    try {
      const done = await action();
      clearError(failKey);
      if (done) setMsg(done);
    } catch (reason) {
      reportError(failKey, failTitle, {
        say: "That did not go through, so nothing was changed. Try again in a moment.",
        details: `${errorText(reason)}${hintP2p && p2pOff ? P2P_HINT : ""}`,
      });
    } finally {
      setBusy(false);
    }
  };

  const ask = (pending: PendingConfirm) => setConfirm(pending);

  /* ── Owner: invitations ── */

  const makeInvite = () =>
    act("team:invite", "Couldn't create the invite code", async () => {
      const made = await createInvite(team.id, 3, 168);
      const key = await revealTeamKey(team.id).catch(() => "");
      setInvite(makeBundle(made.code, key, "crew"));
      return key
        ? "✓ Invite ready — share it (it includes the team key)."
        : "✓ Invite ready. Bind a folder first if you want the team key included.";
    });

  const pairOwnerDevice = () =>
    act("team:pair", "Couldn't create the pairing code", async () => {
      const made = await createOwnerInvite(team.id, 2, 1);
      const key = await revealTeamKey(team.id).catch(() => "");
      const ownerKey = await fetchOwnerKey()
        .then((k) => k.key)
        .catch(() => "");
      setOwnerCode(makeBundle(made.code, key, "owner", ownerKey));
      return "✓ Pairing code ready — valid for one hour. Redeem it on the device itself.";
    });

  const inviteByEmail = () => {
    const target = email.trim();
    if (!target) return;
    void act("team:add-member", "Couldn't add the member", async () => {
      const added = await addMember(team.id, target);
      setEmail("");
      loadMembers();
      return `✓ Added ${added || target}.`;
    });
  };

  /* ── Owner: members ── */

  const changeRole = (m: TeamMember, role: "member" | "viewer") =>
    act("team:role", "Couldn't change the member's role", async () => {
      await setMemberRole(team.id, m.user_id, role);
      loadMembers();
      return role === "viewer"
        ? "✓ Read-only — their writes are now refused by every peer."
        : "✓ They can write to the team again.";
    });

  const dropMember = (m: TeamMember) =>
    ask({
      title: `Remove ${m.email || m.user_id}?`,
      body: "They lose access to this team's memory. Anything they already synced stays on their machine — we cannot reach into it.",
      confirmLabel: "Remove",
      danger: true,
      run: () =>
        void act("team:remove-member", "Couldn't remove the member", async () => {
          await removeMember(team.id, m.user_id);
          loadMembers();
        }),
    });

  /* ── This machine's sync ── */

  const bind = () => {
    if (!folder.trim()) {
      setMsg("Pick the local folder to sync.", true);
      return;
    }
    void act(
      "team:bind",
      "Couldn't bind the folder",
      async () => {
        const key = joinKey.trim();
        const minting = owner && !key;
        const body = await bindFolder(team.id, folder.trim(), { teamKey: key || undefined, generateKey: minting });
        if (minting && body.has_key === true) setRevealed(await revealTeamKey(team.id).catch(() => ""));
        setFolder("");
        setJoinKey("");
        onChanged();
        return "✓ Syncing this team on this device.";
      },
      true,
    );
  };

  const setKeyForBinding = () => {
    if (!binding) return;
    const key = setKey.trim();
    if (!key) {
      setMsg("Paste the team key first.", true);
      return;
    }
    void act("team:set-key", "Couldn't set the team key", async () => {
      await bindFolder(team.id, binding.folder, { teamKey: key });
      setSetKey("");
      onChanged();
      return "✓ Team key set — relay sync enabled.";
    });
  };

  const toggleReveal = () => {
    if (revealed) {
      setRevealed("");
      return;
    }
    void act("team:reveal-key", "Couldn't reveal the team key", async () => {
      setRevealed(await revealTeamKey(team.id));
    });
  };

  const copyThree = () =>
    copyText(`Team ID: ${team.id}\nTeam key: ${revealed}\nOwner key: ${team.owner_id}`).then(
      () => {
        clearError("team:copy");
        setMsg("✓ Copied — send all three; they are useless apart.");
      },
      () => reportError("team:copy", "Couldn't copy", { say: "The text was not copied. Select it and copy it by hand." }),
    );

  const rotate = () =>
    ask({
      title: `Replace the key for "${team.name}"?`,
      body: "A new key is minted here. Send it to every member — the old one keeps working until they have it. Invitation and pairing codes made earlier carry the old key and are discarded.",
      confirmLabel: "Replace key",
      danger: true,
      run: () =>
        void act("team:rotate-key", "Couldn't replace the team key", async () => {
          const changed = await rotateTeamKey(team.id);
          if (!changed) return "Nothing changed — this device already has that key.";
          setInvite("");
          setOwnerCode("");
          setRevealed(await revealTeamKey(team.id).catch(() => ""));
          onChanged();
          return "✓ New key in use. Send it to every member — the old one keeps working until they have it. Any invite or pairing code made earlier has been discarded: it carried the old key.";
        }),
    });

  const unbind = () =>
    ask({
      title: "Stop syncing on this device?",
      body: "This device stops sending and receiving the team's memory. Nothing already stored is deleted — bind the folder again to resume.",
      confirmLabel: "Stop syncing",
      danger: true,
      run: () =>
        void act("team:unbind", "Couldn't stop syncing", async () => {
          await unbindFolder(team.id);
          setRevealed("");
          onChanged();
          return "Stopped syncing on this device.";
        }),
    });

  /* ── What the key carries (owner) ── */

  const grants = binding?.grants ?? { chat: true, memory: true, decisions: false };
  const changeGrant = (field: "memory" | "chat", on: boolean) =>
    act("team:grants", "Couldn't change what this key carries", async () => {
      await setGrants(team.id, { [field]: on });
      onChanged();
    });

  const unpinDecisions = () =>
    act("team:unpin-decisions", "Couldn't unpin this key", async () => {
      await setOwnerChannel("");
      // Every bound team, so no key keeps carrying decisions; one refusal does not stop the rest.
      await Promise.allSettled(bindings.filter((b) => !b.removed).map((b) => setGrants(b.teamId, { decisions: false })));
      onChanged();
      return "Decisions are shared with the crew team again.";
    });

  /* ── Owner: delete ── */

  const remove = () =>
    ask({
      title: `Delete "${team.name}"?`,
      body: "Deletes the team and its shared memory for everyone. Members keep whatever already synced to their own machines. This cannot be undone.",
      confirmLabel: "Delete team",
      danger: true,
      requireText: team.name,
      run: () =>
        void act("team:delete", "Couldn't delete the team", async () => {
          await deleteTeam(team.id);
          onChanged();
          onClose();
        }),
    });

  return (
    <Modal
      title={team.name}
      description={`${team.role || "member"} · ${bound ? "syncing on this device" : "not syncing here"}`}
      onClose={onClose}
      fitViewport
    >
      <div className="space-y-6 px-5 pb-5">
        {msg.text ? <Notice tone={msg.bad ? "danger" : "ok"}>{msg.text}</Notice> : null}

        {binding?.removed ? (
          <Notice tone="danger">
            This device was removed from the team by its owner. It sends and receives nothing for this team until the
            owner allows it again.
          </Notice>
        ) : null}

        {owner ? (
          <Card title="Invite" description="Bring people and your own devices into this team.">
            <Row
              label="Invitation code"
              description="A code for up to 3 people, valid 7 days. It carries the team key once a folder is bound."
            >
              <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={() => void makeInvite()}>
                Create invite code
              </button>
            </Row>
            {invite ? (
              <Row label="">
                <div className="w-full min-w-0 max-w-[520px]">
                  <SecretBox value={invite} warning="Anyone with this code can join and read the team's memory." />
                </div>
              </Row>
            ) : null}
            <Row
              label="Your own devices"
              description="Pair another device of yours: it can then approve what your agents are blocked on. Valid one hour."
            >
              <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={() => void pairOwnerDevice()}>
                Pair an owner device
              </button>
            </Row>
            {ownerCode ? (
              <Row label="">
                <div className="w-full min-w-0 max-w-[520px]">
                  <SecretBox
                    value={ownerCode}
                    warning="Whoever redeems this can approve what your agents are blocked on. Type it into your own device, don't share it."
                  />
                </div>
              </Row>
            ) : null}
            <Row label="Add by email" description="An existing Incord account.">
              <input
                className={`${INPUT} w-56`}
                type="email"
                placeholder="name@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && inviteByEmail()}
              />
              <button type="button" className={SECONDARY_BUTTON} disabled={busy || !email.trim()} onClick={inviteByEmail}>
                Add
              </button>
            </Row>
          </Card>
        ) : null}

        <Card title="Members">
          {!members ? (
            <Block>
              <span className="text-[12px] text-content/45">{membersFailed ? "Not available" : "Reading members…"}</span>
            </Block>
          ) : !members.length ? (
            <Block>
              <span className="text-[12px] text-content/45">No members listed.</span>
            </Block>
          ) : (
            members.map((m) => (
              <div key={m.user_id} className="flex items-center gap-2 border-b border-content/5 px-4 py-2.5 last:border-b-0">
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-content/85">{m.email || m.user_id}</span>
                <span title={m.role === "viewer" ? "read-only — every peer refuses their writes" : undefined}>
                  <Badge tone={m.role === "owner" ? "accent" : "neutral"}>
                    {m.role === "viewer" ? "read-only" : m.role || "member"}
                  </Badge>
                </span>
                {owner && m.role !== "owner" ? (
                  <>
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      disabled={busy}
                      onClick={() => void changeRole(m, m.role === "viewer" ? "member" : "viewer")}
                    >
                      {m.role === "viewer" ? "Allow writing" : "Make read-only"}
                    </button>
                    <button type="button" className={DANGER_BUTTON} disabled={busy} onClick={() => dropMember(m)}>
                      Remove
                    </button>
                  </>
                ) : null}
              </div>
            ))
          )}
        </Card>

        <Card title="Sync on this device">
          {p2pOff ? (
            <Block>
              <span className="text-[12px] text-content/55">
                Not running here — start the memory service with MEMORY_P2P_ENABLED.
              </span>
            </Block>
          ) : !binding ? (
            <Block>
              <div className="space-y-3">
                <p className="text-[12px] leading-relaxed text-content/55">
                  Nothing syncs until a local folder is bound.{" "}
                  {owner ? "Binding generates the team key here." : "Paste the team key a member shared."}
                </p>
                <FolderPicker value={folder} onChange={setFolder} />
                {!owner ? (
                  <input
                    className={INPUT}
                    placeholder="Team key (paste the one a member shared)"
                    value={joinKey}
                    onChange={(e) => setJoinKey(e.target.value)}
                  />
                ) : null}
                <button type="button" className={PRIMARY_BUTTON} disabled={busy || !folder} onClick={bind}>
                  {owner && !joinKey.trim() ? "Bind folder + generate key" : "Bind folder"}
                </button>
              </div>
            </Block>
          ) : (
            <>
              <Row
                label="Syncing from"
                description={<span className="break-all font-mono text-[11.5px]">{binding.folder}</span>}
              />
              <Block>
                {binding.codeMismatch ? (
                  <Notice tone="danger">
                    This may be the wrong folder. Only {binding.codeMatch ?? 0}% of its files match your teammates'.
                    Re-bind, or you'll pour an unrelated project into the team's memory.
                  </Notice>
                ) : binding.codeMatch !== null ? (
                  <span className="text-[12px] text-content/55">
                    Same project as your teammates · {binding.codeMatch}% file overlap
                  </span>
                ) : (
                  <span className="text-[12px] text-content/45">Folder match not checked yet — needs a teammate online.</span>
                )}
              </Block>
              {!binding.hasKey ? (
                <Block>
                  <div className="space-y-2">
                    <Notice tone="warn">No team key — relay sync is disabled.</Notice>
                    <div className="flex gap-2">
                      <input
                        className={INPUT}
                        placeholder="Paste the team key"
                        value={setKey}
                        onChange={(e) => setSetKey(e.target.value)}
                      />
                      <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={setKeyForBinding}>
                        Set key
                      </button>
                    </div>
                  </div>
                </Block>
              ) : null}
              {binding.hasKey && revealed ? (
                <Block>
                  <div className="space-y-3">
                    <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-content/45">
                      Send these three to your teammate
                    </div>
                    <SecretBox label="Team ID" value={team.id} />
                    <SecretBox label="Team key" value={revealed} warning="Anyone with this key can read the team's memory." />
                    <SecretBox label="Owner key" value={team.owner_id} />
                    <button type="button" className={SECONDARY_BUTTON} onClick={() => void copyThree()}>
                      Copy all three
                    </button>
                  </div>
                </Block>
              ) : null}
              <Block>
                <div className="flex flex-wrap gap-2">
                  {binding.hasKey ? (
                    <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={toggleReveal}>
                      {revealed ? "Hide" : "Show what to send a teammate"}
                    </button>
                  ) : null}
                  {binding.hasKey && owner ? (
                    <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={rotate}>
                      Replace team key
                    </button>
                  ) : null}
                  <button type="button" className={DANGER_BUTTON} disabled={busy} onClick={unbind}>
                    Stop syncing
                  </button>
                </div>
              </Block>
            </>
          )}
        </Card>

        {owner && binding && !p2pOff ? (
          <Card title="What this key carries" description="Choose what travels to everyone holding the team key.">
            <Row label="Team memory" description="Conversations and code the team shares.">
              <Switch label="Team memory" on={grants.memory} disabled={busy} onChange={(on) => void changeGrant("memory", on)} />
            </Row>
            <Row label="Crew chat" description="Messages between the team's members.">
              <Switch label="Crew chat" on={grants.chat} disabled={busy} onChange={(on) => void changeGrant("chat", on)} />
            </Row>
            <Block>
              {binding.grants?.decisions ?? decisionsPinned ? (
                <div className="space-y-2">
                  <Notice tone="warn">
                    This key is still pinned as the one carrying your approvals, from before your owner key existed. It
                    is no longer how they are protected — your owner key seals them — so this pin only decides which
                    team's log they travel in.
                  </Notice>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    disabled={busy}
                    title="Stop routing your approvals through this team's log"
                    onClick={() => void unpinDecisions()}
                  >
                    Unpin this key
                  </button>
                </div>
              ) : (
                <span className="text-[12px] text-content/45">
                  Your approvals are not on this key. They are sealed with your owner key and open only on your own
                  devices.
                </span>
              )}
            </Block>
          </Card>
        ) : null}

        {!p2pOff ? (
          <p className="text-[12px] text-content/45">This team's machines, and how they reach each other, are on the Network page.</p>
        ) : null}

        {binding && !p2pOff ? <MergePanel teamId={team.id} memberId={memberId} /> : null}

        {owner ? <TeamDevices teamId={team.id} /> : null}

        {owner ? (
          <div className="flex justify-end">
            <button type="button" className={DANGER_BUTTON} disabled={busy} onClick={remove}>
              Delete team
            </button>
          </div>
        ) : null}
      </div>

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
    </Modal>
  );
}
