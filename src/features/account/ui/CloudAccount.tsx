// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { PrivateEmail } from "../../../shared/ui/PrivateEmail";
import { PrivateText } from "../../../shared/ui/PrivateText";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { errorText } from "../../team/model/teamEngine";
import {
  Block,
  Card,
  ConfirmDialog,
  DANGER_BUTTON,
  INPUT,
  PRIMARY_BUTTON,
  Row,
  SECONDARY_BUTTON,
  SecretBox,
  Spinner,
  type PendingConfirm,
} from "../../team/ui/parts";
import {
  isCloudSignedIn,
  createCloudKey,
  fetchCloudKeys,
  fetchCloudOverview,
  KEY_SERVICES,
  keyLimitReached,
  keyNameProblem,
  MAX_KEY_NAME,
  onCloudSessionChange,
  revokeCloudKey,
  signInCloud,
  signOutCloud,
  type CloudKeyList,
  type CloudOverview,
  type KeyService,
} from "../model/cloudAuth";
import { memoryServer, onMemoryServerChange, type MemoryServer } from "../model/memoryServer";

/** Whether this machine is signed in to the Incord cloud account; re-renders on sign-in and sign-out. */
export function useCloudSignedIn(): boolean {
  return useSyncExternalStore(onCloudSessionChange, isCloudSignedIn);
}

/** The server cloud sync uses (Settings › Account › Memory server); re-renders when it changes. */
export function useMemoryServer(): MemoryServer {
  return useSyncExternalStore(onMemoryServerChange, memoryServer);
}

/**
 * The signed-in account, its plan and subscriptions, read again on every
 * sign-in and change of server; null while signed out, unread or unreadable.
 */
export function useCloudOverview(): CloudOverview | null {
  const signedIn = useCloudSignedIn();
  const { gateway } = useMemoryServer();
  const [overview, setOverview] = useState<CloudOverview | null>(null);

  useEffect(() => {
    setOverview(null);
    if (!signedIn) return;
    let live = true;
    fetchCloudOverview().then(
      (next) => {
        if (!live) return;
        clearError("account:cloud-overview");
        setOverview(next);
      },
      (reason: unknown) => {
        if (live) reportError("account:cloud-overview", "Couldn't read your Incord account", { say: "Your account details did not load. Check your internet connection and try again.", details: errorText(reason) });
      },
    );
    return () => {
      live = false;
    };
  }, [signedIn, gateway]);

  return overview;
}

const date = (seconds: number | null) => (seconds ? new Date(seconds * 1000).toLocaleDateString() : null);

/**
 * The account row of Settings › Account: sign in to the chosen server in the
 * system browser, or who is signed in and on which plan.
 */
export function CloudSignInRow({ syncOn, overview }: { syncOn: boolean; overview: CloudOverview | null }) {
  const signedIn = useCloudSignedIn();
  const server = useMemoryServer();
  const [waiting, setWaiting] = useState(false);
  const attempt = useRef<AbortController | null>(null);

  useEffect(() => () => attempt.current?.abort(), []);

  const signIn = async () => {
    const controller = new AbortController();
    attempt.current = controller;
    setWaiting(true);
    try {
      await signInCloud(controller.signal);
      clearError("account:cloud-sign-in");
    } catch (reason) {
      if (!controller.signal.aborted) reportError("account:cloud-sign-in", "Couldn't sign in to Incord", { say: "You are not signed in. Try signing in again.", details: errorText(reason) });
    } finally {
      if (attempt.current === controller) attempt.current = null;
      setWaiting(false);
    }
  };

  if (waiting) {
    return (
      <Row label="Waiting for the browser…" description="Approve Watchman on the Incord page that opened in your browser, then come back here.">
        <button type="button" className={SECONDARY_BUTTON} onClick={() => attempt.current?.abort()}>
          Cancel
        </button>
      </Row>
    );
  }

  if (!signedIn) {
    return (
      <Row
        label={
          <span className="inline-flex items-center gap-2">
            <Dot on={false} />
            Not signed in
          </span>
        }
        description={
          server.kind === "incord"
            ? `Sign in to your Incord account (${server.gateway}) to sync memory across devices and make API keys. It opens in your browser.`
            : `Sign in to your account on your own server (${server.gateway}) to sync memory across devices. It opens in your browser.`
        }
      >
        <button type="button" className={PRIMARY_BUTTON} onClick={() => void signIn()}>
          Sign in
        </button>
      </Row>
    );
  }

  const plan = overview?.tier ? `${overview.tier} plan` : "";
  return (
    <Row
      label={
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Dot on />
          {overview?.email ? (
            <>
              <span className="shrink-0">Signed in as</span>
              <PrivateEmail email={overview.email} />
            </>
          ) : (
            "Signed in"
          )}
        </span>
      }
      description={[
        plan,
        syncOn ? "Signing out here leaves cloud sync running; stop it below." : "",
      ]
        .filter(Boolean)
        .join(" · ") || "Signed in to your Incord account."}
    >
      <button
        type="button"
        className={SECONDARY_BUTTON}
        onClick={() =>
          void signOutCloud().then(
            () => clearError("account:cloud-sign-out"),
            (reason: unknown) => reportError("account:cloud-sign-out", "Couldn't sign out of Incord", { say: "You are still signed in. Try signing out again.", details: errorText(reason) }),
          )
        }
      >
        Sign out
      </button>
    </Row>
  );
}

/** Settings › Account › API keys: the account's keys for Incord cloud services. */
export function ApiKeysCard() {
  const signedIn = useCloudSignedIn();
  const [list, setList] = useState<CloudKeyList | null>(null);
  const [name, setName] = useState("");
  const [service, setService] = useState<KeyService>("memory");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ name: string; secret: string } | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

  const refresh = useCallback(() => {
    fetchCloudKeys().then(
      (next) => {
        clearError("account:cloud-keys");
        setList(next);
      },
      (reason: unknown) => reportError("account:cloud-keys", "Couldn't read your API keys", { say: "Your keys did not load. Try again in a moment.", details: errorText(reason) }),
    );
  }, []);

  useEffect(() => {
    setList(null);
    setCreated(null);
    if (signedIn) refresh();
  }, [signedIn, refresh]);

  const create = async () => {
    if (keyNameProblem(name)) return;
    setBusy(true);
    try {
      const key = await createCloudKey(name, service);
      clearError("account:cloud-key-create");
      setCreated({ name: key.name, secret: key.secret });
      setName("");
      refresh();
    } catch (reason) {
      reportError("account:cloud-key-create", "Couldn't create the key", { say: "No key was created. Try again.", details: errorText(reason) });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    try {
      await revokeCloudKey(id);
      clearError("account:cloud-key-revoke");
    } catch (reason) {
      reportError("account:cloud-key-revoke", "Couldn't revoke the key", { say: "The key still works. Try revoking it again.", details: errorText(reason) });
    } finally {
      refresh();
    }
  };

  return (
    <Card
      title="API keys"
      description={`Keys let your own code and tools call Incord cloud services as your account. Each key is for one service.${
        list?.max ? ` ${list.activeCount} of ${list.max} in use.` : ""
      }`}
    >
      {!signedIn ? (
        <Block>
          <span className="text-[12px] text-content/45">Sign in to your Incord account above to make API keys.</span>
        </Block>
      ) : (
        <ApiKeysBody
          list={list}
          name={name}
          service={service}
          busy={busy}
          created={created}
          onNameChange={setName}
          onServiceChange={setService}
          onClearCreated={() => setCreated(null)}
          onCreate={() => void create()}
          onAskRevoke={(key) =>
            setConfirm({
              title: `Revoke “${key.name || key.id}”?`,
              body: "Anything using this key stops working at once. This can't be undone.",
              confirmLabel: "Revoke key",
              danger: true,
              run: () => void revoke(key.id),
            })
          }
        />
      )}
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
    </Card>
  );
}

function ApiKeysBody({
  list,
  name,
  service,
  busy,
  created,
  onNameChange,
  onServiceChange,
  onClearCreated,
  onCreate,
  onAskRevoke,
}: {
  list: CloudKeyList | null;
  name: string;
  service: KeyService;
  busy: boolean;
  created: { name: string; secret: string } | null;
  onNameChange: (next: string) => void;
  onServiceChange: (next: KeyService) => void;
  onClearCreated: () => void;
  onCreate: () => void;
  onAskRevoke: (key: CloudKeyList["keys"][number]) => void;
}) {
  const problem = name ? keyNameProblem(name) : null;
  const full = keyLimitReached(list);
  const active = list?.keys.filter((k) => k.active) ?? [];

  return (
    <>
      {created ? (
        <Block>
          <SecretBox
            label={`New key “${created.name}”`}
            value={created.secret}
            warning="Copy it now — it is shown only this once."
          />
          <div className="mt-2 flex justify-end">
            <button type="button" className={SECONDARY_BUTTON} onClick={onClearCreated}>
              Done
            </button>
          </div>
        </Block>
      ) : null}
      <Block>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onCreate();
          }}
        >
          <input
            aria-label="Key name"
            value={name}
            maxLength={MAX_KEY_NAME}
            onChange={(event) => onNameChange(event.target.value)}
            placeholder="Key name, e.g. Build server"
            className={INPUT}
          />
          <div className="w-36 shrink-0">
            <SearchableSelect
              label="Service"
              value={service}
              options={KEY_SERVICES}
              onChange={(next) => onServiceChange(next as KeyService)}
              searchable={false}
            />
          </div>
          <button type="submit" className={PRIMARY_BUTTON} disabled={busy || full || !name.trim() || problem !== null}>
            {busy ? "Creating…" : "Create key"}
          </button>
        </form>
        {problem ? <span className="mt-1 block text-[11.5px] text-red-400">{problem}</span> : null}
        {full ? (
          <span className="mt-1 block text-[11.5px] text-content/55">
            Your plan allows {list?.max} active keys and all are in use. Revoke one below to make another.
          </span>
        ) : null}
      </Block>
      <ApiKeyListRows list={list} active={active} onAskRevoke={onAskRevoke} />
    </>
  );
}

function ApiKeyListRows({
  list,
  active,
  onAskRevoke,
}: {
  list: CloudKeyList | null;
  active: CloudKeyList["keys"];
  onAskRevoke: (key: CloudKeyList["keys"][number]) => void;
}) {
  if (list === null) return <Spinner label="Reading your keys…" />;
  if (!active.length) {
    return (
      <Block>
        <span className="text-[12px] text-content/45">No API keys yet.</span>
      </Block>
    );
  }
  return (
    <>
      {active.map((key) => (
        <Row
          key={key.id}
          label={<PrivateText value={key.name || key.id} label="API key" showEye />}
          description={[
            date(key.createdAt) ? `Created ${date(key.createdAt)}` : "",
            date(key.lastUsedAt) ? `last used ${date(key.lastUsedAt)}` : "never used",
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <button type="button" className={DANGER_BUTTON} onClick={() => onAskRevoke(key)}>
            Revoke
          </button>
        </Row>
      ))}
    </>
  );
}

function Dot({ on }: { on: boolean }) {
  return <span aria-hidden className={`size-2 shrink-0 rounded-full ${on ? "bg-emerald-500" : "bg-content/30"}`} />;
}
