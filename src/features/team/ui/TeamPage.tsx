// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, LoaderCircle, Plus, Users } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { MEMORY_ENGINE_ORIGIN } from "../../memory/model/memoryEngine";
import { Badge } from "../../memory/ui/settingsList";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import {
  bindFolder,
  createTeam,
  deviceSyncing,
  errorText,
  fetchBindings,
  fetchOwnerChannel,
  fetchPeers,
  fetchTeams,
  joinWithCode,
  looksLikeNodeKey,
  looksLikeTeamKey,
  readBundle,
  revealTeamKey,
  setOwnerKey,
  unbindFolder,
  watchTeams,
  type Binding,
  type Bundle,
  type Team,
} from "../model/teamEngine";
import { FolderPicker } from "./FolderPicker";
import {
  Block,
  Card,
  ConfirmDialog,
  DANGER_BUTTON,
  INPUT,
  Notice,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  SecretBox,
  type PendingConfirm,
} from "./parts";
import { TeamDetail } from "./TeamDetail";

const P2P_HINT = " — is the local memory service running with MEMORY_P2P_ENABLED?";

/**
 * Teams, in Settings › Team: shared memory across people. Create one from a
 * folder, join one with the three values an owner sends (or a cloud
 * invitation), and open a team to manage its members, keys and this
 * machine's sync. The settings page around it supplies the title and scroller.
 */
export function TeamPage() {
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [teamsFailed, setTeamsFailed] = useState(false);
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [bindsLoaded, setBindsLoaded] = useState(false);
  const [p2pOff, setP2pOff] = useState(false);
  const [memberId, setMemberId] = useState("");
  const [syncing, setSyncing] = useState<boolean | null>(null);
  const [pinned, setPinned] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"create" | "join" | null>(null);
  /** Team keys that arrived inside an invitation, waiting for the bind. */
  const [pastedKeys, setPastedKeys] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [orphanKey, setOrphanKey] = useState<Record<string, string>>({});

  const say = (text: string) => setNote(text);

  const loadTeams = useCallback(() => {
    fetchTeams().then(
      (list) => {
        setTeams(list);
        setTeamsFailed(false);
        clearError("team:list");
      },
      (reason: unknown) => {
        setTeams((current) => current ?? []);
        setTeamsFailed(true);
        reportError(
          "team:list",
          "Couldn't read your teams",
          {
            say: "Your teams could not be loaded. Check that Incord is running and this computer is signed in to your account, then try again.",
            details: `From the memory engine at ${MEMORY_ENGINE_ORIGIN}: ${errorText(reason)}. Teams live on your Incord account, so this machine must be linked to one.`,
          },
        );
      },
    );
  }, []);

  const loadBindings = useCallback(() => {
    fetchBindings()
      .then(
        async (b) => {
          setBindings(b.bindings);
          setMemberId(b.memberId);
          setP2pOff(false);
          clearError("team:device");
          // "On" only when a bound team confirms this machine and it reaches a teammate.
          const live = b.bindings.filter((x) => !x.removed);
          const checks = await Promise.all(
            live.map((x) =>
              fetchPeers(x.teamId).then(
                (peers) => deviceSyncing(peers, b.nodeId),
                () => false,
              ),
            ),
          );
          setSyncing(checks.some(Boolean));
        },
        (reason: unknown) => {
          setP2pOff(true);
          setSyncing(false);
          reportError(
            "team:device",
            "Device sync isn't answering",
            {
              say: "Team sync is not running on this computer, so teams will not sync yet. Restart Incord, then try again.",
              details: `${errorText(reason)}. Start the memory service with MEMORY_P2P_ENABLED=1 to sync teams on this machine.`,
            },
          );
        },
      )
      .finally(() => setBindsLoaded(true));
    fetchOwnerChannel().then(setPinned, () => setPinned(""));
  }, []);

  const reload = useCallback(() => {
    loadTeams();
    loadBindings();
  }, [loadTeams, loadBindings]);

  useEffect(() => {
    reload();
    const timer = window.setInterval(loadBindings, 10_000);
    const stop = watchTeams(reload);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }, [reload, loadBindings]);

  const bindingFor = useMemo(() => new Map(bindings.map((b) => [b.teamId, b])), [bindings]);
  const teamIds = useMemo(() => new Set((teams ?? []).map((t) => t.id)), [teams]);
  const orphans = bindings.filter((b) => !teamIds.has(b.teamId));
  const openTeam = teams?.find((t) => t.id === open) ?? null;

  const bound = (id: string) => {
    const b = bindingFor.get(id);
    return !!b && !b.removed;
  };
  const boundCount = (teams ?? []).filter((t) => bound(t.id)).length;
  const removedNames = (teams ?? []).filter((t) => bindingFor.get(t.id)?.removed).map((t) => t.name);

  const statusDetail = (() => {
    if (p2pOff) return "Not running on this device — nothing is syncing.";
    if (syncing === null) return "Checking with the team…";
    if (removedNames.length)
      return `Removed from ${removedNames.join(", ")} by the team's owner. This device sends and receives nothing for ${
        removedNames.length === 1 ? "it" : "them"
      }.`;
    if (!teams?.length) return "No teams yet.";
    if (!syncing && boundCount)
      return "Bound here, but no teammate has confirmed this device yet — it syncs once one is reachable.";
    const unbound = teams.length - boundCount;
    if (unbound)
      return `${unbound} of ${teams.length} not syncing here yet. Open one below and bind a local folder — nothing syncs until you do.`;
    return "Every team is bound to a folder here, and this machine is in touch with the team.";
  })();

  const loading = teams === null;

  return (
    <div>
      <div className="flex flex-col gap-8">
        <div className="flex items-center justify-end gap-2">
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setDialog("join")}>
            Join a team
          </button>
          <button type="button" className={PRIMARY_BUTTON} onClick={() => setDialog("create")}>
            <Plus className="size-3.5" />
            Create team
          </button>
        </div>

        {note ? <Notice tone="ok">{note}</Notice> : null}

        <Card title="Device sync">
          <div className="flex items-start gap-3 px-4 py-3.5">
            <span
              className={`mt-1 size-2 shrink-0 rounded-full ${
                syncing ? "bg-emerald-400" : p2pOff ? "bg-red-400" : "bg-content/30"
              }`}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-content">
                {syncing ? "On" : "Off"}
                <span className="ml-2 text-[12px] font-normal tabular-nums text-content/45">
                  {boundCount}/{teams?.length ?? 0} syncing
                </span>
              </div>
              <p className="mt-1 text-[12px] leading-relaxed text-content/50">{statusDetail}</p>
              {p2pOff ? (
                <p className="mt-1 text-[11.5px] text-content/40">Start the memory service with MEMORY_P2P_ENABLED=1.</p>
              ) : null}
            </div>
          </div>
        </Card>

        <Card title="Your teams">
          {loading ? (
            <div className="flex items-center gap-2 px-4 py-3.5 text-[12px] text-content/50">
              <LoaderCircle className="size-3.5 animate-spin" />
              Reading your teams…
            </div>
          ) : teamsFailed && !teams.length ? (
            <Block>
              <p className="text-[12px] leading-relaxed text-content/45">
                Not available. Folders already syncing here are listed below.
              </p>
            </Block>
          ) : !teams.length ? (
            <Block>
              <div className="flex items-center gap-3 text-[12.5px] text-content/50">
                <Users className="size-4 text-content/35" />
                No teams yet — create one, or join with the values an owner sent you.
              </div>
            </Block>
          ) : (
            teams.map((t) => {
              const b = bindingFor.get(t.id);
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setOpen(t.id)}
                  className="flex w-full items-center gap-3 border-b border-content/5 px-4 py-3 text-left last:border-b-0 hover:bg-content/3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-content">{t.name}</div>
                    <div className="mt-0.5 truncate text-[11.5px] text-content/45">
                      {b?.removed
                        ? "Removed from this team by its owner"
                        : b
                          ? `Syncing on this device · ${b.folder}`
                          : "Not bound to a folder here"}
                    </div>
                  </div>
                  <Badge tone={b && !b.removed ? "ok" : "neutral"}>{b && !b.removed ? "synced" : "not synced"}</Badge>
                  <Badge tone={t.role === "owner" ? "accent" : "neutral"}>
                    {t.role === "viewer" ? "read-only" : t.role || "member"}
                  </Badge>
                  <ChevronRight className="size-4 text-content/35" />
                </button>
              );
            })
          )}
        </Card>

        {!loading && bindsLoaded && orphans.length ? (
          <Card
            title="Syncing on this device"
            description={
              teamsFailed
                ? "Team names and members aren't available — but these folders are syncing here."
                : "Folders syncing here for teams that are not in your team list."
            }
          >
            {orphans.map((b) => (
              <div key={b.teamId} className="border-b border-content/5 px-4 py-3 last:border-b-0">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 truncate font-mono text-[12px] text-content/85" title={b.teamId}>
                    {b.teamId.slice(0, 12)}…
                  </span>
                  {b.hasKey ? <Badge tone="ok">holds the key</Badge> : null}
                  {b.removed ? <Badge tone="warn">removed by owner</Badge> : null}
                  <span className="min-w-0 flex-1 truncate text-[11.5px] text-content/45" title={b.folder}>
                    {b.folder}
                  </span>
                  {b.hasKey ? (
                    <button
                      type="button"
                      className={SECONDARY_BUTTON}
                      onClick={() =>
                        orphanKey[b.teamId]
                          ? setOrphanKey((m) => ({ ...m, [b.teamId]: "" }))
                          : revealTeamKey(b.teamId).then(
                              (key) => {
                                clearError("team:reveal-key");
                                setOrphanKey((m) => ({ ...m, [b.teamId]: key }));
                              },
                              (reason: unknown) =>
                                reportError("team:reveal-key", "Couldn't reveal the team key", {
                                  say: "The team key could not be shown. Try again in a moment.",
                                  details: errorText(reason),
                                }),
                            )
                      }
                    >
                      {orphanKey[b.teamId] ? "Hide key" : "Show team key"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={DANGER_BUTTON}
                    onClick={() =>
                      setConfirm({
                        title: "Stop syncing on this device?",
                        body: "This device stops sending and receiving the team's memory. Nothing already stored is deleted — bind the folder again to resume.",
                        confirmLabel: "Stop syncing",
                        danger: true,
                        run: () =>
                          unbindFolder(b.teamId).then(
                            () => {
                              clearError("team:unbind");
                              say("Stopped syncing on this device.");
                              loadBindings();
                            },
                            (reason: unknown) =>
                              reportError("team:unbind", "Couldn't stop syncing", {
                                say: "Syncing was not stopped on this device. Try again in a moment.",
                                details: errorText(reason),
                              }),
                          ),
                      })
                    }
                  >
                    Stop syncing
                  </button>
                </div>
                {orphanKey[b.teamId] ? (
                  <div className="mt-2">
                    <SecretBox value={orphanKey[b.teamId]} warning="Anyone with this key can read the team's memory." />
                  </div>
                ) : null}
              </div>
            ))}
          </Card>
        ) : null}
      </div>

      {dialog === "create" ? (
        <CreateTeamDialog
          onClose={() => setDialog(null)}
          onDone={(text) => {
            say(text);
            reload();
          }}
        />
      ) : null}

      {dialog === "join" ? (
        <JoinTeamDialog
          p2pOff={p2pOff}
          onClose={() => setDialog(null)}
          onKey={(teamId, key) => setPastedKeys((m) => ({ ...m, [teamId]: key }))}
          onDone={(text) => {
            say(text);
            reload();
          }}
        />
      ) : null}

      {openTeam ? (
        <TeamDetail
          key={openTeam.id}
          team={openTeam}
          binding={bindingFor.get(openTeam.id)}
          bound={bound(openTeam.id)}
          bindings={bindings}
          memberId={memberId}
          p2pOff={p2pOff}
          pastedKey={pastedKeys[openTeam.id] ?? ""}
          decisionsPinned={pinned === openTeam.id}
          onClose={() => setOpen(null)}
          onChanged={reload}
        />
      ) : null}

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

function CreateTeamDialog({ onClose, onDone }: { onClose: () => void; onDone: (text: string) => void }) {
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (!name.trim()) return setError("Enter a team name.");
    if (!folder.trim()) return setError("Pick the folder this team shares.");
    setBusy(true);
    setError("");
    try {
      await createTeam(name.trim(), folder.trim());
      clearError("team:create");
      onDone("✓ Team created — you own it, and its key was generated here.");
      onClose();
    } catch (reason) {
      reportError("team:create", "Couldn't create the team", {
        say: "The team was not created. Try again in a moment.",
        details: errorText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Create a team"
      description="Creating the team binds it and generates the team key here — you are the owner, so there is no key to paste."
      onClose={onClose}
      fitViewport
    >
      <div className="space-y-4 px-5 pb-5">
        <label className="block space-y-1.5">
          <span className="text-[11.5px] font-medium text-content/60">Team name</span>
          <input
            className={INPUT}
            autoFocus
            placeholder="Team name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && folder && void submit()}
          />
        </label>
        <div className="space-y-1.5">
          <span className="text-[11.5px] font-medium text-content/60">Folder it shares</span>
          <FolderPicker value={folder} onChange={setFolder} />
        </div>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={SECONDARY_BUTTON} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={PRIMARY_BUTTON}
            disabled={busy || !name.trim() || !folder.trim()}
            onClick={() => void submit()}
          >
            {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {busy ? "Creating…" : "Create team"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function JoinTeamDialog({
  p2pOff,
  onClose,
  onKey,
  onDone,
}: {
  p2pOff: boolean;
  onClose: () => void;
  onKey: (teamId: string, key: string) => void;
  onDone: (text: string) => void;
}) {
  const [teamId, setTeamId] = useState("");
  const [teamKey, setTeamKey] = useState("");
  const [ownerKey, setOwnerKeyValue] = useState("");
  const [folder, setFolder] = useState("");
  const [crewCode, setCrewCode] = useState("");
  const [ownerCode, setOwnerCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  /** The peer-to-peer join: the three values the owner sent, and a folder. Needs no account. */
  const joinDirect = async () => {
    const id = teamId.trim();
    const key = teamKey.trim();
    const owner = ownerKey.trim();
    if (!id || !key || !folder) return setError("Team ID, team key and a folder are all needed.");
    if (looksLikeNodeKey(key))
      return setError("That is the OWNER key (64 hex characters), not the team key — swap the two boxes.");
    if (owner && /=$/.test(owner))
      return setError("That is the TEAM key (ends in '='), not the owner key — swap the two boxes.");
    setBusy(true);
    setError("");
    try {
      await bindFolder(id, folder, { teamKey: key, ownerKey: owner || undefined });
      clearError("team:join");
      onDone(
        owner
          ? "✓ Joined — syncing this folder, and the owner's roster is verifiable here."
          : "✓ Joined and syncing. WITHOUT the owner key this machine cannot verify what the owner signs — ask for it and re-join to fix that.",
      );
      onClose();
    } catch (reason) {
      reportError("team:join", "Couldn't join the team", {
        say: "You did not join the team. Check the details you entered, then try again.",
        details: `${errorText(reason)}${p2pOff ? P2P_HINT : ""}`,
      });
    } finally {
      setBusy(false);
    }
  };

  /** The cloud join: an invitation code (a crew code, an owner pairing code, or both). Needs a linked account. */
  const joinWithCodes = async () => {
    for (const raw of [crewCode, ownerCode]) {
      if (looksLikeTeamKey(raw))
        return setError(
          "That is the team KEY, not an invitation. Ask the owner for the code from 'Create invite code', or use the three boxes above.",
        );
    }
    const entries: { box: "crew" | "owner"; bundle: Bundle }[] = [];
    if (crewCode.trim()) entries.push({ box: "crew", bundle: readBundle(crewCode) });
    if (ownerCode.trim()) entries.push({ box: "owner", bundle: readBundle(ownerCode) });
    if (!entries.length) return setError("Paste a crew invitation code, an owner pairing code, or both.");
    for (const { box, bundle } of entries) {
      if (bundle.kind && bundle.kind !== box)
        return setError(
          `That is a${bundle.kind === "crew" ? " crew invitation" : "n owner pairing code"}, pasted into the ${
            box === "crew" ? "crew invitation" : "owner pairing code"
          } box. Nothing was redeemed, so the code is unspent — move it to the other box.`,
        );
    }
    setBusy(true);
    setError("");
    const done: string[] = [];
    try {
      for (const { bundle } of entries) {
        const joined = await joinWithCode(bundle.code);
        if (bundle.teamKey && joined.teamId) onKey(joined.teamId, bundle.teamKey);
        if (bundle.ownerKey) {
          try {
            await setOwnerKey(bundle.ownerKey);
            clearError("team:set-owner-key");
          } catch (reason) {
            reportError("team:set-owner-key", "Couldn't store the owner key here", {
              say: "The owner key was not saved on this computer. Try again in a moment.",
              details: errorText(reason),
            });
          }
        }
        done.push(
          joined.role === "owner-device"
            ? `✓ Paired to "${joined.name}" as your own device.`
            : `✓ Joined "${joined.name}". Open it and bind a folder to start syncing.`,
        );
      }
      clearError("team:join-code");
      onDone(done.join(" "));
      onClose();
    } catch (reason) {
      reportError("team:join-code", "Couldn't redeem the code", {
        say: "The code was not accepted. Check that you pasted it in full, then try again.",
        details: errorText(reason),
      });
      if (done.length) onDone(done.join(" "));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Join a team"
      description="Paste the three values the owner sent you, and pick the folder this machine shares."
      onClose={onClose}
      fitViewport
    >
      <div className="space-y-4 px-5 pb-5">
        <label className="block space-y-1.5">
          <span className="text-[11.5px] font-medium text-content/60">Team ID</span>
          <input className={INPUT} autoFocus placeholder="team-…" value={teamId} onChange={(e) => setTeamId(e.target.value)} />
        </label>
        <label className="block space-y-1.5">
          <span className="text-[11.5px] font-medium text-content/60">Team key</span>
          <input
            className={INPUT}
            placeholder="44 characters, ends in ="
            value={teamKey}
            onChange={(e) => setTeamKey(e.target.value)}
          />
        </label>
        <label className="block space-y-1.5">
          <span className="text-[11.5px] font-medium text-content/60">Owner key (optional, but it lets you verify the owner)</span>
          <input
            className={INPUT}
            placeholder="64 hex characters"
            value={ownerKey}
            onChange={(e) => setOwnerKeyValue(e.target.value)}
          />
        </label>
        <div className="space-y-1.5">
          <span className="text-[11.5px] font-medium text-content/60">Folder this machine shares</span>
          <FolderPicker value={folder} onChange={setFolder} />
        </div>
        <div className="flex justify-end">
          <button
            type="button"
            className={PRIMARY_BUTTON}
            disabled={busy || !teamId.trim() || !teamKey.trim() || !folder}
            onClick={() => void joinDirect()}
          >
            {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            Join and sync
          </button>
        </div>

        <details className="rounded-lg border border-content/10 px-3 py-2">
          <summary className="cursor-pointer text-[12px] text-content/65">
            I have an invitation code instead (cloud teams — needs an Incord account)
          </summary>
          <div className="mt-3 space-y-3">
            <input
              className={INPUT}
              placeholder="Crew invitation code"
              value={crewCode}
              onChange={(e) => setCrewCode(e.target.value)}
            />
            <input
              className={INPUT}
              placeholder="Owner pairing code"
              value={ownerCode}
              onChange={(e) => setOwnerCode(e.target.value)}
            />
            <div className="flex justify-end">
              <button
                type="button"
                className={SECONDARY_BUTTON}
                disabled={busy || (!crewCode.trim() && !ownerCode.trim())}
                onClick={() => void joinWithCodes()}
              >
                Redeem code
              </button>
            </div>
          </div>
        </details>

        {error ? <Notice tone="danger">{error}</Notice> : null}
      </div>
    </Modal>
  );
}
