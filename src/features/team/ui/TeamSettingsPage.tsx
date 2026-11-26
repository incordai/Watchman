// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { LoaderCircle } from "../../../shared/ui/icons";
import { MEMORY_ENGINE_ORIGIN } from "../../memory/model/memoryEngine";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { errorText, fetchBindings, fetchOwnerKey, setOwnerKey, type Bindings, type OwnerKey } from "../model/teamEngine";
import { Block, Card, INPUT, Notice, PRIMARY_BUTTON, Row, SECONDARY_BUTTON, SecretBox } from "./parts";
import { TeamPage } from "./TeamPage";
import { SettingsTabs } from "../../settings/ui/settingsControls";

/**
 * Settings › Team: everything about teams in one place — create and join
 * them, run the ones you own, and what THIS device holds for them: the owner
 * key that seals your approvals, and the ids teammates see it by.
 */
export function TeamSettingsPage() {
  const [owner, setOwner] = useState<OwnerKey | null>(null);
  const [ownerFailed, setOwnerFailed] = useState(false);
  const [device, setDevice] = useState<Bindings | null>(null);
  const [deviceFailed, setDeviceFailed] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const loadOwner = useCallback(() => {
    fetchOwnerKey().then(
      (key) => {
        setOwner(key);
        setOwnerFailed(false);
        clearError("team:owner-key");
      },
      (reason: unknown) => {
        setOwnerFailed(true);
        reportError(
          "team:owner-key",
          "Couldn't read the owner key",
          {
            say: "The owner key could not be loaded. Check that Incord is running, then try again.",
            details: `From the memory engine at ${MEMORY_ENGINE_ORIGIN}: ${errorText(reason)}`,
          },
        );
      },
    );
  }, []);
  useEffect(() => {
    loadOwner();
    fetchBindings().then(
      (b) => {
        setDevice(b);
        setDeviceFailed(false);
        clearError("team:device");
      },
      (reason: unknown) => {
        setDeviceFailed(true);
        reportError(
          "team:device",
          "Device sync isn't answering",
          {
            say: "Team sync is not running on this computer, so teams will not sync yet. Restart Incord, then try again.",
            details: `${errorText(reason)}. Start the memory service with MEMORY_P2P_ENABLED=1 to sync teams on this machine.`,
          },
        );
      },
    );
  }, [loadOwner]);

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setNote(null);
    try {
      setNote(await action());
      clearError("team:set-owner-key");
    } catch (reason) {
      reportError("team:set-owner-key", "Couldn't set the owner key", {
        say: "The owner key was not changed. Try again in a moment.",
        details: errorText(reason),
      });
    } finally {
      setBusy(false);
    }
  };

  const mint = () =>
    run(async () => {
      await setOwnerKey("");
      loadOwner();
      return "Owner key created on this device.";
    });

  const adopt = () =>
    run(async () => {
      await setOwnerKey(paste.trim());
      setPaste("");
      loadOwner();
      return "This device now holds your owner key.";
    });

  return (
    <div className="space-y-5">
      {note ? <Notice tone="ok">{note}</Notice> : null}

      <SettingsTabs
        label="Team sections"
        tabs={[
          {
            id: "teams",
            label: "Teams",
            description: "Create and join teams, and manage the teams you own.",
            content: <TeamPage />,
          },
          {
            id: "owner-key",
            label: "Owner key",
            description: "Seals what your agents ask you and what the proxy notes for you, so only your own devices can open it. Carry it to your other devices to approve from them too.",
            content: (
              <Card
                title="Your owner key"
                description="Seals what your agents ask you and what the proxy notes for you, so only your own devices can open it. Carry it to your other devices to approve from them too."
              >
                {!owner ? (
                  <Block>
                    {ownerFailed ? (
                      <span className="text-[12px] text-content/45">Not available</span>
                    ) : (
                      <span className="flex items-center gap-2 text-[12px] text-content/50">
                        <LoaderCircle className="size-3.5 animate-spin" />
                        Reading…
                      </span>
                    )}
                  </Block>
                ) : owner.hasKey ? (
                  <>
                    <Row label="Owner key" description={owner.withheld || "Held on this device."}>
                      {!owner.withheld ? (
                        <button type="button" className={SECONDARY_BUTTON} onClick={() => setShowKey((v) => !v)}>
                          {showKey ? "Hide key" : "Show key to pair another device"}
                        </button>
                      ) : null}
                    </Row>
                    {showKey && owner.key ? (
                      <Block>
                        <SecretBox
                          value={owner.key}
                          warning="Whoever holds this key can read and answer what your agents ask you. Only carry it to your own devices."
                        />
                      </Block>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Row
                      label="No owner key on this device"
                      description="Create one if this is your first device. If another device of yours already has one, paste it below instead."
                    >
                      <button type="button" className={PRIMARY_BUTTON} disabled={busy} onClick={() => void mint()}>
                        Create my owner key
                      </button>
                    </Row>
                    <Row label="Use the key from your other device">
                      <input
                        className={`${INPUT} w-64`}
                        placeholder="Paste your owner key"
                        value={paste}
                        onChange={(e) => setPaste(e.target.value)}
                      />
                      <button type="button" className={SECONDARY_BUTTON} disabled={busy || !paste.trim()} onClick={() => void adopt()}>
                        Use this key
                      </button>
                    </Row>
                  </>
                )}
              </Card>
            ),
          },
          {
            id: "device",
            label: "This device",
            description: "How your teammates' machines know this one.",
            content: (
              <Card title="This device" description="How your teammates' machines know this one.">
                {!device ? (
                  <Block>
                    {deviceFailed ? (
                      <span className="text-[12px] text-content/45">Not available</span>
                    ) : (
                      <span className="flex items-center gap-2 text-[12px] text-content/50">
                        <LoaderCircle className="size-3.5 animate-spin" />
                        Reading…
                      </span>
                    )}
                  </Block>
                ) : (
                  <>
                    <Block>
                      <SecretBox label="Device id" value={device.nodeId || "—"} />
                    </Block>
                    {device.memberId ? (
                      <Block>
                        <SecretBox label="Member id" value={device.memberId} />
                      </Block>
                    ) : null}
                  </>
                )}
              </Card>
            ),
          },
        ]}
      />
    </div>
  );
}
