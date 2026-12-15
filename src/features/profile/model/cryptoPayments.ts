// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { CLOUD_WEB_ORIGIN, ENGINE_API } from "../../../config/engineApi";
import { fetchEngine } from "../../memory/model/memoryEngine";

export type CryptoChainId = "bnb" | "eth" | "polygon" | "base";

export type MobileWalletApp = "trust" | "metamask" | "coinbase" | "rainbow" | "other";

export interface CryptoChainMeta {
  id: CryptoChainId;
  chainId: number;
  caip2: string;
  name: string;
  shortLabel: string;
  nativeSymbol: string;
  explorerTxPrefix: string;
  popularAssets: readonly string[];
}

export const CRYPTO_CHAINS: readonly CryptoChainMeta[] = [
  {
    id: "bnb",
    chainId: 56,
    caip2: "eip155:56",
    name: "BNB Smart Chain",
    shortLabel: "BNB",
    nativeSymbol: "BNB",
    explorerTxPrefix: "https://bscscan.com/tx/",
    popularAssets: ["BNB", "USDT", "USDC"],
  },
  {
    id: "eth",
    chainId: 1,
    caip2: "eip155:1",
    name: "Ethereum",
    shortLabel: "ETH",
    nativeSymbol: "ETH",
    explorerTxPrefix: "https://etherscan.io/tx/",
    popularAssets: ["ETH", "USDT", "USDC"],
  },
  {
    id: "polygon",
    chainId: 137,
    caip2: "eip155:137",
    name: "Polygon",
    shortLabel: "Polygon",
    nativeSymbol: "POL",
    explorerTxPrefix: "https://polygonscan.com/tx/",
    popularAssets: ["POL", "USDT", "USDC"],
  },
  {
    id: "base",
    chainId: 8453,
    caip2: "eip155:8453",
    name: "Base",
    shortLabel: "Base",
    nativeSymbol: "ETH",
    explorerTxPrefix: "https://basescan.org/tx/",
    popularAssets: ["ETH", "USDC"],
  },
];

export const MOBILE_WALLET_APPS: readonly { id: MobileWalletApp; label: string }[] = [
  { id: "trust", label: "Trust Wallet" },
  { id: "metamask", label: "MetaMask" },
  { id: "coinbase", label: "Coinbase Wallet" },
  { id: "rainbow", label: "Rainbow" },
  { id: "other", label: "Other WalletConnect" },
];

export interface CryptoWallet {
  id: string;
  label: string;
  token: string;
  address: string;
  wallet_app: string;
  chains: CryptoChainId[];
  is_default: boolean;
  wc_topic?: string | null;
  wc_peer_name?: string | null;
  added_at_ms: number;
}

export interface PreparedCryptoTx {
  from: string;
  to: string;
  value_hex: string;
  data_hex: string;
}

export interface CryptoPaymentRequest {
  id: string;
  wallet_id: string;
  wallet_label: string;
  wallet_token: string;
  from_address: string;
  chain: CryptoChainId;
  chain_id: number;
  caip2: string;
  to_address: string;
  asset: string;
  amount: string;
  amount_base_units: string;
  token_contract?: string | null;
  decimals: number;
  merchant: string;
  reason: string;
  tx: PreparedCryptoTx;
  eip681_uri: string;
  status:
    | "pending_wallet_approval"
    | "pushed_to_wallet"
    | "submitted"
    | "rejected"
    | "failed"
    | "cancelled";
  tx_hash?: string | null;
  explorer_url?: string | null;
  error?: string | null;
  owner_card_token?: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface CryptoState {
  ok: boolean;
  walletconnect_project_id: string;
  auto_push_to_mobile: boolean;
  wallets: CryptoWallet[];
  requests: CryptoPaymentRequest[];
}

export interface WalletConnectPairingResult {
  topic: string;
  address: string;
  peerName: string;
  walletApp: MobileWalletApp;
  chains: CryptoChainId[];
}

export function shortAddress(address: string): string {
  const s = address.trim();
  if (s.length < 12) return s;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

export function chainMeta(id: string): CryptoChainMeta {
  return CRYPTO_CHAINS.find((c) => c.id === id) ?? CRYPTO_CHAINS[0]!;
}

export function walletDeepLink(app: "trust" | "metamask", wcUri: string): string {
  const encoded = encodeURIComponent(wcUri);
  if (app === "trust") return `https://link.trustwallet.com/wc?uri=${encoded}`;
  return `https://metamask.app.link/wc?uri=${encoded}`;
}

export async function fetchCryptoState(): Promise<CryptoState | null> {
  try {
    const res = await fetchEngine(ENGINE_API.privacy.crypto);
    if (!res.ok) return null;
    return (await res.json()) as CryptoState;
  } catch {
    return null;
  }
}

export async function updateCryptoConfig(patch: {
  walletconnect_project_id?: string;
  auto_push_to_mobile?: boolean;
}): Promise<boolean> {
  const res = await fetchEngine(ENGINE_API.privacy.cryptoConfig, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  return res.ok;
}

export async function saveCryptoWallet(input: {
  id?: string;
  label: string;
  address: string;
  wallet_app: string;
  chains: CryptoChainId[];
  is_default?: boolean;
  wc_topic?: string | null;
  wc_peer_name?: string | null;
}): Promise<CryptoWallet[]> {
  const res = await fetchEngine(ENGINE_API.privacy.cryptoWallets, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    wallets?: CryptoWallet[];
  };
  if (!res.ok || !body.ok) {
    throw new Error(body.error ?? `memory engine answered ${res.status}`);
  }
  return body.wallets ?? [];
}

export async function removeCryptoWallet(id: string): Promise<CryptoWallet[]> {
  const res = await fetchEngine(ENGINE_API.privacy.cryptoWallet(id), {
    method: "DELETE",
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    wallets?: CryptoWallet[];
  };
  if (!res.ok || !body.ok) {
    throw new Error(body.error ?? `memory engine answered ${res.status}`);
  }
  return body.wallets ?? [];
}

export async function prepareCryptoPayment(input: {
  wallet_id?: string;
  chain: CryptoChainId;
  to: string;
  amount: string;
  asset?: string;
  token_contract?: string;
  decimals?: number;
  merchant?: string;
  reason?: string;
}): Promise<CryptoPaymentRequest> {
  const res = await fetchEngine(ENGINE_API.privacy.cryptoPrepare, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    request?: CryptoPaymentRequest;
  };
  if ((!res.ok && res.status !== 202) || !body.ok || !body.request) {
    throw new Error(body.error ?? `memory engine answered ${res.status}`);
  }
  return body.request;
}

export async function updateCryptoRequestStatus(
  id: string,
  patch: {
    status: CryptoPaymentRequest["status"];
    tx_hash?: string;
    error?: string;
  },
): Promise<CryptoPaymentRequest | null> {
  const res = await fetchEngine(ENGINE_API.privacy.cryptoRequestStatus(id), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => ({}))) as { request?: CryptoPaymentRequest };
  return body.request ?? null;
}

// ═══════════════════════ WalletConnect v2 SignClient ═══════════════════════

type WcSignClient = Awaited<ReturnType<(typeof import("@walletconnect/sign-client"))["default"]["init"]>>;

let cachedClient: WcSignClient | null = null;
let cachedProjectId = "";
let initPromise: Promise<WcSignClient> | null = null;

function inferWalletApp(peerName: string): MobileWalletApp {
  const lower = peerName.toLowerCase();
  if (lower.includes("trust")) return "trust";
  if (lower.includes("metamask")) return "metamask";
  if (lower.includes("coinbase")) return "coinbase";
  if (lower.includes("rainbow")) return "rainbow";
  return "other";
}

function caip2ToChainId(caip2: string): CryptoChainId | null {
  const match = CRYPTO_CHAINS.find((c) => c.caip2.toLowerCase() === caip2.toLowerCase());
  return match?.id ?? null;
}

/**
 * Lazy-initialize WalletConnect v2 SignClient.
 * When `eth_sendTransaction` is sent on an active session, WalletConnect Relay
 * automatically delivers a native APNs / FCM push notification to the user's
 * mobile wallet (Trust Wallet, MetaMask, Coinbase Wallet, Rainbow, etc.).
 */
export async function getWalletConnectClient(projectId: string): Promise<WcSignClient> {
  const pid = projectId.trim();
  if (!pid) {
    throw new Error("Add your free WalletConnect / Reown Project ID first (cloud.reown.com).");
  }
  if (cachedClient && cachedProjectId === pid) {
    return cachedClient;
  }
  if (initPromise && cachedProjectId === pid) {
    return initPromise;
  }
  cachedProjectId = pid;
  initPromise = (async () => {
    const mod = await import("@walletconnect/sign-client");
    const SignClient = mod.default ?? mod.SignClient;
    const client = await SignClient.init({
      projectId: pid,
      metadata: {
        name: "Watchman by Incord",
        description: "Non-custodial AI crypto payments approved on your mobile wallet",
        url: CLOUD_WEB_ORIGIN,
        icons: [`${CLOUD_WEB_ORIGIN}/favicon.ico`],
      },
    });
    cachedClient = client;
    return client;
  })();
  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    cachedProjectId = "";
    throw err;
  }
}

/** Check whether a saved WalletConnect session topic is currently active in local SignClient storage. */
export async function hasActiveWalletConnectSession(projectId: string, topic?: string | null): Promise<boolean> {
  if (!projectId.trim() || !topic?.trim()) return false;
  try {
    const client = await getWalletConnectClient(projectId);
    return client.session.getAll().some((s) => s.topic === topic);
  } catch {
    return false;
  }
}

/**
 * Start a WalletConnect v2 pairing flow for BNB, ETH, Polygon, and Base.
 * Calls `onUri(uri)` immediately so Watchman displays a QR code + Trust/MetaMask deep links,
 * then resolves once the user approves the connection on their mobile wallet.
 */
export async function pairMobileWallet(
  projectId: string,
  chains: CryptoChainId[],
  onUri: (uri: string) => void,
): Promise<WalletConnectPairingResult> {
  const client = await getWalletConnectClient(projectId);
  const selected = chains.length > 0 ? chains : (["bnb", "eth", "polygon", "base"] as CryptoChainId[]);
  const caip2Chains = selected.map((c) => chainMeta(c).caip2);

  const { uri, approval } = await client.connect({
    optionalNamespaces: {
      eip155: {
        chains: caip2Chains,
        methods: ["eth_sendTransaction", "personal_sign", "eth_signTypedData_v4"],
        events: ["chainChanged", "accountsChanged"],
      },
    },
  });

  if (uri) {
    onUri(uri);
  }

  const session = await approval();
  const accounts = session.namespaces.eip155?.accounts ?? [];
  let address = "";
  const approvedChains: CryptoChainId[] = [];
  for (const acct of accounts) {
    // CAIP-10 format: eip155:<chainId>:<0xAddress>
    const parts = acct.split(":");
    if (parts.length === 3) {
      const caip2 = `${parts[0]}:${parts[1]}`;
      const addr = parts[2] ?? "";
      if (!address && /^0x[a-fA-F0-9]{40}$/.test(addr)) {
        address = addr;
      }
      const mapped = caip2ToChainId(caip2);
      if (mapped && !approvedChains.includes(mapped)) {
        approvedChains.push(mapped);
      }
    }
  }
  if (!address) {
    throw new Error("Mobile wallet connected without sharing an EVM 0x address.");
  }
  const peerName = session.peer.metadata?.name?.trim() || "Mobile Wallet";
  return {
    topic: session.topic,
    address,
    peerName,
    walletApp: inferWalletApp(peerName),
    chains: approvedChains.length > 0 ? approvedChains : selected,
  };
}

/**
 * Push a prepared unsigned EVM transaction to the user's paired mobile wallet via WalletConnect v2.
 * WalletConnect Relay automatically delivers the native APNs / FCM push notification to Trust Wallet / MetaMask.
 */
export async function pushPaymentToMobileWallet(
  projectId: string,
  topic: string,
  req: CryptoPaymentRequest,
): Promise<{ status: "submitted" | "rejected" | "failed"; txHash?: string; error?: string }> {
  const client = await getWalletConnectClient(projectId);
  const active = client.session.getAll().find((s) => s.topic === topic);
  if (!active) {
    const errMsg = "WalletConnect session expired — pair your mobile wallet again in Settings > Profile.";
    await updateCryptoRequestStatus(req.id, { status: "failed", error: errMsg });
    return { status: "failed", error: errMsg };
  }

  await updateCryptoRequestStatus(req.id, { status: "pushed_to_wallet" });

  try {
    const result = await client.request<string>({
      topic,
      chainId: req.caip2,
      request: {
        method: "eth_sendTransaction",
        params: [
          {
            from: req.tx.from,
            to: req.tx.to,
            value: req.tx.value_hex,
            data: req.tx.data_hex,
          },
        ],
      },
    });
    const txHash = typeof result === "string" ? result : String(result ?? "");
    await updateCryptoRequestStatus(req.id, { status: "submitted", tx_hash: txHash });
    return { status: "submitted", txHash };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const rejected = /reject|denied|cancel|4001/i.test(msg);
    const status = rejected ? "rejected" : "failed";
    await updateCryptoRequestStatus(req.id, { status, error: msg });
    return { status, error: msg };
  }
}

const autoPushedIds = new Set<string>();

/**
 * Poll Inmem lightly for newly prepared AI crypto payments and automatically push them
 * to the user's paired mobile wallet (Trust Wallet / MetaMask) when `auto_push_to_mobile` is enabled.
 */
export function startCryptoPaymentWatcher(onUpdate?: (state: CryptoState) => void): () => void {
  let stopped = false;
  let running = false;

  let timer = 0;
  const schedule = (ms: number) => {
    if (stopped) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void tick(), ms);
  };

  const tick = async () => {
    if (stopped || running) return;
    if (typeof document !== "undefined" && document.hidden) {
      schedule(60_000);
      return;
    }
    running = true;
    let nextDelay = 60_000;
    try {
      const state = await fetchCryptoState();
      if (!state || stopped) return;
      onUpdate?.(state);
      const active =
        state.auto_push_to_mobile &&
        Boolean(state.walletconnect_project_id.trim()) &&
        state.wallets.length > 0;
      if (!active) return;
      nextDelay = 15_000;

      for (const req of state.requests) {
        if (req.status !== "pending_wallet_approval" || autoPushedIds.has(req.id)) continue;
        const wallet = state.wallets.find((w) => w.id === req.wallet_id);
        if (!wallet?.wc_topic) continue;
        const live = await hasActiveWalletConnectSession(state.walletconnect_project_id, wallet.wc_topic);
        if (!live) continue;
        autoPushedIds.add(req.id);
        void pushPaymentToMobileWallet(state.walletconnect_project_id, wallet.wc_topic, req).then(async () => {
          const fresh = await fetchCryptoState();
          if (fresh && !stopped) onUpdate?.(fresh);
        });
      }
    } finally {
      running = false;
      schedule(nextDelay);
    }
  };

  void tick();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}
