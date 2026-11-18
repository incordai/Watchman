// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { clearInboxCache } from "../../inbox/model/githubTasks";

/**
 * A source's answer as the card reads it. `url` left out means the source
 * named none, so the card keeps the one it shows.
 */
export type TokenConnectionStatus = { connected: boolean; url?: string };

/**
 * The URL-and-token connection behind an inbox source's settings card: its
 * status on mount, Connect, and Disconnect. Used by `GitlabSettings` and
 * `AzureDevOpsSettings` in `InboxSettings.tsx`.
 */
export function useTokenConnection({
  initialUrl,
  status,
  save,
  disconnect,
}: {
  initialUrl: string;
  status: () => Promise<TokenConnectionStatus>;
  save: (url: string, token: string) => Promise<TokenConnectionStatus>;
  disconnect: (url: string) => Promise<TokenConnectionStatus>;
}) {
  const [url, setUrl] = useState(initialUrl);
  const [token, setToken] = useState("");
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void status()
      .then((next) => {
        if (cancelled) return;
        setConnected(next.connected);
        if (next.url !== undefined) setUrl(next.url);
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
    // The status is read once, when the card mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onSave = async () => {
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await save(url, token);
      setUrl(next.url ?? "");
      setToken("");
      setConnected(next.connected);
      clearInboxCache();
    } catch (err: unknown) {
      setConnected(false);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const onDisconnect = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await disconnect(url);
      setConnected(false);
      setUrl(next.url ?? url);
      clearInboxCache();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return {
    url,
    setUrl,
    token,
    setToken,
    connected,
    busy,
    error,
    onSave,
    onDisconnect,
  };
}
