// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { Modal } from "../../../shared/ui/Modal";
import { FolderIconButton } from "../../../shared/ui/FolderIconButton";
import { PrivateText } from "../../../shared/ui/PrivateText";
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
type ActFn = (
  failKey: string,
  failTitle: string,
  action: () => Promise<string | void>,
  hintP2p?: boolean,
) => Promise<void>;

function useTeamMembersState(teamId: string, act: ActFn, ask: (pending: PendingConfirm) => void) {
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [membersFailed, setMembersFailed] = useState(false);
  const [invite, setInvite] = useState("");
  const [ownerCode, setOwnerCode] = useState("");
  const [email, setEmail] = useState("");

  const loadMembers = useCallback(() => {
    fetchMembers(teamId).then(
      (list) => {
        setMembers(list);
        setMembersFailed(false);
        clearError(`team:members:${teamId}`);
      },
      (reason: unknown) => {
        setMembersFailed(true);
        reportError(`team:members:${teamId}`, "Couldn't read the members", {
          say: "The team's members could not be loaded. Try again in a moment.",
          details: errorText(reason),
        });
      },
    );
  }, [teamId]);
  useEffect(loadMembers, [loadMembers]);

  const makeInvite = () =>
    act("team:invite", "Couldn't create the invite code", async () => {
      const made = await createInvite(teamId, 3, 168);
      const key = await revealTeamKey(teamId).catch(() => "");
      setInvite(makeBundle(made.code, key, "crew"));
      return key
        ? "✓ Invite ready — share it (it includes the team key)."
        : "✓ Invite ready. Bind a folder first if you want the team key included.";
    });

  const pairOwnerDevice = () =>
    act("team:pair", "Couldn't create the pairing code", async () => {
      const made = await createOwnerInvite(teamId, 2, 1);
      const key = await revealTeamKey(teamId).catch(() => "");
      const ownerKey = await fetchOwnerKey().then((k) => k.key).catch(() => "");
      setOwnerCode(makeBundle(made.code, key, "owner", ownerKey));
      return "✓ Pairing code ready — valid for one hour. Redeem it on the device itself.";
    });

  const inviteByEmail = () => {
    const target = email.trim();
    if (!target) return;
    void act("team:add-member", "Couldn't add the member", async () => {
      const added = await addMember(teamId, target);
      setEmail("");
      loadMembers();
      return `✓ Added ${added || target}.`;
    });
  };

  const changeRole = (m: TeamMember, role: "member" | "viewer") =>
    act("team:role", "Couldn't change the member's role", async () => {
      await setMemberRole(teamId, m.user_id, role);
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
          await removeMember(teamId, m.user_id);
          loadMembers();
        }),
    });

  const clearInvites = () => {
    setInvite("");
    setOwnerCode("");
  };

  return {
    members, membersFailed, invite, ownerCode, email, setEmail,
    makeInvite, pairOwnerDevice, inviteByEmail, changeRole, dropMember, clearInvites,
  };
}

function copyTeamSecrets(team: Team, revealed: string, setMsg: (text: string, bad?: boolean) => void) {
  return copyText(`Team ID: ${team.id}\nTeam key: ${revealed}\nOwner key: ${team.owner_id}`).then(
    () => {
      clearError("team:copy");
      setMsg("✓ Copied — send all three; they are useless apart.");
    },
    () => reportError("team:copy", "Couldn't copy", { say: "The text was not copied. Select it and copy it by hand." }),
  );
}

function askStopTeamSync(
  teamId: string,
  act: ActFn,
  ask: (pending: PendingConfirm) => void,
  onStopped: () => void,
) {
  ask({
    title: "Stop syncing on this device?",
    body: "This device stops sending and receiving the team's memory. Nothing already stored is deleted — bind the folder again to resume.",
    confirmLabel: "Stop syncing",
    danger: true,
    run: () =>
      void act("team:unbind", "Couldn't stop syncing", async () => {
        await unbindFolder(teamId);
        onStopped();
        return "Stopped syncing on this device.";
      }),
  });
}

function useTeamSyncActions(opts: {
  team: Team;
  owner: boolean;
  binding: Binding | undefined;
  pastedKey: string;
  act: ActFn;
  ask: (pending: PendingConfirm) => void;
  setMsg: (text: string, bad?: boolean) => void;
  onChanged: () => void;
  clearInvites: () => void;
}) {
  const { team, owner, binding, pastedKey, act, ask, setMsg, onChanged, clearInvites } = opts;
  const [folder, setFolder] = useState("");
  const [joinKey, setJoinKey] = useState(pastedKey);
  const [setKey, setSetKey] = useState("");
  const [revealed, setRevealed] = useState("");

  const bind = () => {
    if (!folder.trim()) return setMsg("Pick the local folder to sync.", true);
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
    if (!key) return setMsg("Paste the team key first.", true);
    void act("team:set-key", "Couldn't set the team key", async () => {
      await bindFolder(team.id, binding.folder, { teamKey: key });
      setSetKey("");
      onChanged();
      return "✓ Team key set — relay sync enabled.";
    });
  };

  const toggleReveal = () => {
    if (revealed) return setRevealed("");
    void act("team:reveal-key", "Couldn't reveal the team key", async () => {
      setRevealed(await revealTeamKey(team.id));
    });
  };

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
          clearInvites();
          setRevealed(await revealTeamKey(team.id).catch(() => ""));
          onChanged();
          return "✓ New key in use. Send it to every member — the old one keeps working until they have it. Any invite or pairing code made earlier has been discarded: it carried the old key.";
        }),
    });

  return {
    folder, setFolder, joinKey, setJoinKey, setKey, setSetKey, revealed,
    bind, setKeyForBinding, toggleReveal,
    copyThree: () => copyTeamSecrets(team, revealed, setMsg),
    rotate,
    unbind: () => askStopTeamSync(team.id, act, ask, () => { setRevealed(""); onChanged(); }),
  };
}

function TeamInviteCard({
  busy,
  invite,
  ownerCode,
  email,
  onMakeInvite,
  onPairOwner,
  onEmailChange,
  onInviteByEmail,
}: {
  busy: boolean;
  invite: string;
  ownerCode: string;
  email: string;
  onMakeInvite: () => void;
  onPairOwner: () => void;
  onEmailChange: (email: string) => void;
  onInviteByEmail: () => void;
}) {
  return (
    <Card title="Invite" description="Bring people and your own devices into this team.">
      <Row
        label="Invitation code"
        description="A code for up to 3 people, valid 7 days. It carries the team key once a folder is bound."
      >
        <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={onMakeInvite}>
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
        <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={onPairOwner}>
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
          onChange={(e) => onEmailChange(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onInviteByEmail()}
        />
        <button type="button" className={SECONDARY_BUTTON} disabled={busy || !email.trim()} onClick={onInviteByEmail}>
          Add
        </button>
      </Row>
    </Card>
  );
}

function TeamMembersCard({
  owner,
  busy,
  members,
  membersFailed,
  onChangeRole,
  onDropMember,
}: {
  owner: boolean;
  busy: boolean;
  members: TeamMember[] | null;
  membersFailed: boolean;
  onChangeRole: (m: TeamMember, role: "member" | "viewer") => void;
  onDropMember: (m: TeamMember) => void;
}) {
  return (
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
            <span className="min-w-0 flex-1 text-[12.5px] text-content/85">
              <PrivateText value={m.email || m.user_id} label="member" />
            </span>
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
                  onClick={() => onChangeRole(m, m.role === "viewer" ? "member" : "viewer")}
                >
                  {m.role === "viewer" ? "Allow writing" : "Make read-only"}
                </button>
                <button type="button" className={DANGER_BUTTON} disabled={busy} onClick={() => onDropMember(m)}>
                  Remove
                </button>
              </>
            ) : null}
          </div>
        ))
      )}
    </Card>
  );
}

function TeamBoundSyncBody({
  team,
  owner,
  busy,
  binding,
  sync,
}: {
  team: Team;
  owner: boolean;
  busy: boolean;
  binding: Binding;
  sync: ReturnType<typeof useTeamSyncActions>;
}) {
  return (
    <>
      <Row label="Syncing from">
        <FolderIconButton path={binding.folder} label="Open project folder" />
      </Row>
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
                value={sync.setKey}
                onChange={(e) => sync.setSetKey(e.target.value)}
              />
              <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={sync.setKeyForBinding}>
                Set key
              </button>
            </div>
          </div>
        </Block>
      ) : null}
      {binding.hasKey && sync.revealed ? (
        <Block>
          <div className="space-y-3">
            <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-content/45">
              Send these three to your teammate
            </div>
            <SecretBox label="Team ID" value={team.id} />
            <SecretBox label="Team key" value={sync.revealed} warning="Anyone with this key can read the team's memory." />
            <SecretBox label="Owner key" value={team.owner_id} />
            <button type="button" className={SECONDARY_BUTTON} onClick={() => void sync.copyThree()}>
              Copy all three
            </button>
          </div>
        </Block>
      ) : null}
      <Block>
        <div className="flex flex-wrap gap-2">
          {binding.hasKey ? (
            <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={sync.toggleReveal}>
              {sync.revealed ? "Hide" : "Show what to send a teammate"}
            </button>
          ) : null}
          {binding.hasKey && owner ? (
            <button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={sync.rotate}>
              Replace team key
            </button>
          ) : null}
          <button type="button" className={DANGER_BUTTON} disabled={busy} onClick={sync.unbind}>
            Stop syncing
          </button>
        </div>
      </Block>
    </>
  );
}

function TeamSyncCard({
  team,
  owner,
  busy,
  p2pOff,
  binding,
  sync,
}: {
  team: Team;
  owner: boolean;
  busy: boolean;
  p2pOff: boolean;
  binding: Binding | undefined;
  sync: ReturnType<typeof useTeamSyncActions>;
}) {
  return (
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
            <FolderPicker value={sync.folder} onChange={sync.setFolder} />
            {!owner ? (
              <input
                className={INPUT}
                placeholder="Team key (paste the one a member shared)"
                value={sync.joinKey}
                onChange={(e) => sync.setJoinKey(e.target.value)}
              />
            ) : null}
            <button type="button" className={PRIMARY_BUTTON} disabled={busy || !sync.folder} onClick={sync.bind}>
              {owner && !sync.joinKey.trim() ? "Bind folder + generate key" : "Bind folder"}
            </button>
          </div>
        </Block>
      ) : (
        <TeamBoundSyncBody team={team} owner={owner} busy={busy} binding={binding} sync={sync} />
      )}
    </Card>
  );
}

function TeamGrantsCard({
  busy,
  binding,
  decisionsPinned,
  onChangeGrant,
  onUnpinDecisions,
}: {
  busy: boolean;
  binding: Binding;
  decisionsPinned: boolean;
  onChangeGrant: (field: "memory" | "chat", on: boolean) => void;
  onUnpinDecisions: () => void;
}) {
  const grants = binding.grants ?? { chat: true, memory: true, decisions: false };
  return (
    <Card title="What this key carries" description="Choose what travels to everyone holding the team key.">
      <Row label="Team memory" description="Conversations and code the team shares.">
        <Switch label="Team memory" on={grants.memory} disabled={busy} onChange={(on) => onChangeGrant("memory", on)} />
      </Row>
      <Row label="Crew chat" description="Messages between the team's members.">
        <Switch label="Crew chat" on={grants.chat} disabled={busy} onChange={(on) => onChangeGrant("chat", on)} />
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
              onClick={onUnpinDecisions}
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
  );
}

type TeamDetailProps = {
  decisionsPinned: boolean;
  team: Team;
  binding: Binding | undefined;
  bound: boolean;
  bindings: Binding[];
  memberId: string;
  p2pOff: boolean;
  pastedKey: string;
  onClose: () => void;
  onChanged: () => void;
};

function TeamDetailBody({
  team,
  owner,
  busy,
  msg,
  binding,
  memberId,
  p2pOff,
  decisionsPinned,
  mem,
  sync,
  onChangeGrant,
  onUnpinDecisions,
  onRemove,
}: {
  team: Team;
  owner: boolean;
  busy: boolean;
  msg: { text: string; bad: boolean };
  binding: Binding | undefined;
  memberId: string;
  p2pOff: boolean;
  decisionsPinned: boolean;
  mem: ReturnType<typeof useTeamMembersState>;
  sync: ReturnType<typeof useTeamSyncActions>;
  onChangeGrant: (field: "memory" | "chat", on: boolean) => void;
  onUnpinDecisions: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="space-y-6 px-5 pb-5">
      {msg.text ? <Notice tone={msg.bad ? "danger" : "ok"}>{msg.text}</Notice> : null}
      {binding?.removed ? (
        <Notice tone="danger">
          This device was removed from the team by its owner. It sends and receives nothing for this team until the
          owner allows it again.
        </Notice>
      ) : null}
      {owner ? (
        <TeamInviteCard
          busy={busy}
          invite={mem.invite}
          ownerCode={mem.ownerCode}
          email={mem.email}
          onMakeInvite={() => void mem.makeInvite()}
          onPairOwner={() => void mem.pairOwnerDevice()}
          onEmailChange={mem.setEmail}
          onInviteByEmail={mem.inviteByEmail}
        />
      ) : null}
      <TeamMembersCard
        owner={owner}
        busy={busy}
        members={mem.members}
        membersFailed={mem.membersFailed}
        onChangeRole={(m, r) => void mem.changeRole(m, r)}
        onDropMember={mem.dropMember}
      />
      <TeamSyncCard team={team} owner={owner} busy={busy} p2pOff={p2pOff} binding={binding} sync={sync} />
      {owner && binding && !p2pOff ? (
        <TeamGrantsCard
          busy={busy}
          binding={binding}
          decisionsPinned={decisionsPinned}
          onChangeGrant={onChangeGrant}
          onUnpinDecisions={onUnpinDecisions}
        />
      ) : null}
      {!p2pOff ? (
        <p className="text-[12px] text-content/45">This team's machines, and how they reach each other, are on the Network page.</p>
      ) : null}
      {binding && !p2pOff ? <MergePanel teamId={team.id} memberId={memberId} /> : null}
      {owner ? <TeamDevices teamId={team.id} /> : null}
      {owner ? (
        <div className="flex justify-end">
          <button type="button" className={DANGER_BUTTON} disabled={busy} onClick={onRemove}>
            Delete team
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function TeamDetail(props: TeamDetailProps) {
  const { team, binding, bound, bindings, memberId, p2pOff, pastedKey, decisionsPinned, onClose, onChanged } = props;
  const owner = team.role === "owner";
  const [msg, setMsgState] = useState({ text: "", bad: false });
  const setMsg = (text: string, bad = false) => setMsgState({ text, bad });
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

  const act: ActFn = async (failKey, failTitle, action, hintP2p = false) => {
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
  const mem = useTeamMembersState(team.id, act, ask);
  const sync = useTeamSyncActions({
    team, owner, binding, pastedKey, act, ask, setMsg, onChanged, clearInvites: mem.clearInvites,
  });

  const changeGrant = (field: "memory" | "chat", on: boolean) =>
    void act("team:grants", "Couldn't change what this key carries", async () => {
      await setGrants(team.id, { [field]: on });
      onChanged();
    });

  const unpinDecisions = () =>
    void act("team:unpin-decisions", "Couldn't unpin this key", async () => {
      await setOwnerChannel("");
      await Promise.allSettled(bindings.filter((b) => !b.removed).map((b) => setGrants(b.teamId, { decisions: false })));
      onChanged();
      return "Decisions are shared with the crew team again.";
    });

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
      <TeamDetailBody
        team={team}
        owner={owner}
        busy={busy}
        msg={msg}
        binding={binding}
        memberId={memberId}
        p2pOff={p2pOff}
        decisionsPinned={decisionsPinned}
        mem={mem}
        sync={sync}
        onChangeGrant={changeGrant}
        onUnpinDecisions={unpinDecisions}
        onRemove={remove}
      />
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
