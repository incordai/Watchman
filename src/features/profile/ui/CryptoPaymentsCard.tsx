// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useState } from "react";
import { openLink } from "../../browser/model/openLink";
import { PrivateText, SecretInput } from "../../../shared/ui/PrivateText";
import { QrCode } from "../../../shared/ui/QrCode";
import { Plus, Trash2 } from "../../../shared/ui/icons";
import {
  chainMeta,
  CRYPTO_CHAINS,
  fetchCryptoState,
  MOBILE_WALLET_APPS,
  pairMobileWallet,
  prepareCryptoPayment,
  pushPaymentToMobileWallet,
  removeCryptoWallet,
  saveCryptoWallet,
  shortAddress,
  startCryptoPaymentWatcher,
  updateCryptoConfig,
  updateCryptoRequestStatus,
  walletDeepLink,
  type CryptoChainId,
  type CryptoPaymentRequest,
  type CryptoState,
  type MobileWalletApp,
} from "../model/cryptoPayments";

/** Clean brand logo only (no pill container) for BNB, ETH, Polygon, and Base. */
function ChainLogo({ chain, className = "size-4 shrink-0" }: { chain: CryptoChainId; className?: string }) {
  if (chain === "bnb") {
    return (
      <svg viewBox="0 0 24 24" className={`${className} text-[#F0B90B]`} fill="currentColor" aria-label="BNB">
        <path d="M12 2.5 7.4 7.1l1.8 1.8L12 6.1l2.8 2.8 1.8-1.8L12 2.5Zm-6.6 6.6L3.6 10.9 5.4 12.7 7.2 10.9 5.4 9.1Zm13.2 0-1.8 1.8 1.8 1.8 1.8-1.8-1.8-1.8ZM12 9.2 9.2 12 12 14.8 14.8 12 12 9.2Zm-2.8 5.9-1.8 1.8L12 21.5l4.6-4.6-1.8-1.8L12 17.9l-2.8-2.8Z" />
      </svg>
    );
  }
  if (chain === "eth") {
    return (
      <svg viewBox="0 0 24 24" className={`${className} text-[#627EEA]`} fill="currentColor" aria-label="Ethereum">
        <path d="M12 2 6.2 12.1 12 15.5l5.8-3.4L12 2Zm0 15L6.2 13.6 12 22l5.8-8.4L12 17Z" />
      </svg>
    );
  }
  if (chain === "polygon") {
    return (
      <svg viewBox="0 0 24 24" className={`${className} text-[#8247E5]`} fill="currentColor" aria-label="Polygon">
        <path d="M16.4 8.2a1.3 1.3 0 0 0-1.3 0l-2.9 1.7-2 1.1-2.9 1.7a1.3 1.3 0 0 1-1.3 0L3.8 11.4a1.3 1.3 0 0 1-.6-1.1V7.7c0-.4.2-.9.6-1.1L6 5.3a1.3 1.3 0 0 1 1.3 0l2.2 1.3c.4.2.6.6.6 1.1v1.7l2-1.1V6.6c0-.4-.2-.9-.6-1.1L7.3 3.1a1.3 1.3 0 0 0-1.3 0L1.8 5.5a1.3 1.3 0 0 0-.6 1.1v4.8c0 .4.2.9.6 1.1L6 14.9a1.3 1.3 0 0 0 1.3 0l2.9-1.7 2-1.1 2.9-1.7a1.3 1.3 0 0 1 1.3 0l2.2 1.3c.4.2.6.6.6 1.1v2.6c0 .4-.2.9-.6 1.1l-2.2 1.3a1.3 1.3 0 0 1-1.3 0l-2.2-1.3a1.3 1.3 0 0 1-.6-1.1v-1.7l-2 1.1v1.7c0 .4.2.9.6 1.1l4.2 2.4a1.3 1.3 0 0 0 1.3 0l4.2-2.4c.4-.2.6-.6.6-1.1v-4.8c0-.4-.2-.9-.6-1.1l-4.2-2.4Z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className={`${className} text-[#0052FF]`} fill="currentColor" aria-label="Base">
      <path d="M12 2.5A9.5 9.5 0 1 0 21.5 12h-9.7a.8.8 0 0 1 0-1.6h9.6A9.5 9.5 0 0 0 12 2.5Z" />
    </svg>
  );
}

/** Clean logo only for mobile wallet apps (Trust Wallet, MetaMask, WalletConnect). */
function WalletAppLogo({ app, className = "size-4 shrink-0" }: { app: string; className?: string }) {
  const key = app.toLowerCase();
  if (key === "trust") {
    return (
      <svg viewBox="0 0 24 24" className={`${className} text-[#3375BB]`} fill="none" stroke="currentColor" strokeWidth="2" aria-label="Trust Wallet">
        <path d="M12 3 4.5 6.2V12c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6.2L12 3Z" strokeLinejoin="round" />
      </svg>
    );
  }
  if (key === "metamask") {
    return (
      <svg viewBox="0 0 24 24" className={`${className} text-[#E2761B]`} fill="currentColor" aria-label="MetaMask">
        <path d="M20.5 3.5 13 9l1.4-3.3 6.1-2.2ZM3.5 3.5 10.9 9.1 9.6 5.7 3.5 3.5Zm14.2 12.2-2 3 4.2 1.2 1.2-4.1-3.4-.1ZM2.9 15.8l1.2 4.1 4.2-1.2-2-3-3.4.1Zm5.2-5.4L6.9 12.2l4.1.2-.1-4.5-2.8 2.5Zm7.8 0-2.9-2.6-.1 4.6 4.1-.2-1.1-1.8ZM8.3 18.7l2.5-1.2-2.2-1.7-.3 2.9Zm4.9-1.2 2.5 1.2-.3-2.9-2.2 1.7Z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className={`${className} text-[#3B99FC]`} fill="none" stroke="currentColor" strokeWidth="2" aria-label="WalletConnect">
      <path d="M6.5 9.5c3-3 8-3 11 0M9 12.2c1.7-1.7 4.3-1.7 6 0M11.2 14.8l.8.8.8-.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function statusLabel(status: CryptoPaymentRequest["status"]): { text: string; tone: string } {
  switch (status) {
    case "pending_wallet_approval":
      return { text: "Awaiting mobile wallet", tone: "text-amber-500" };
    case "pushed_to_wallet":
      return { text: "Push sent to phone", tone: "text-accent" };
    case "submitted":
      return { text: "Signed & sent", tone: "text-emerald-500" };
    case "rejected":
      return { text: "Rejected in wallet", tone: "text-red-400" };
    case "failed":
      return { text: "Failed", tone: "text-red-400" };
    case "cancelled":
      return { text: "Cancelled", tone: "text-content/45" };
  }
}

/**
 * Settings › Profile › Crypto Payments (Web3):
 * Non-custodial Web3 addresses (BNB, ETH, Polygon, Base) + WalletConnect v2 pairing.
 * AI prepares unsigned payments; Watchman pushes the approval notification directly
 * to the owner's mobile wallet (Trust Wallet / MetaMask) so private keys stay on the phone.
 */
export function CryptoPaymentsCard({ onChanged }: { onChanged?: () => void }) {
  const [state, setState] = useState<CryptoState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // WalletConnect Project ID form
  const [projectId, setProjectId] = useState("");
  const [pairingUri, setPairingUri] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);

  // Add Web3 address manually
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [walletApp, setWalletApp] = useState<MobileWalletApp>("trust");
  const [chains, setChains] = useState<CryptoChainId[]>(["bnb", "eth", "polygon", "base"]);

  // Test prepare form (collapsed by default)
  const [showTestPrepare, setShowTestPrepare] = useState(false);
  const [testChain, setTestChain] = useState<CryptoChainId>("bnb");
  const [testAsset, setTestAsset] = useState("BNB");
  const [testTo, setTestTo] = useState("");
  const [testAmount, setTestAmount] = useState("0.001");
  const [testReason, setTestReason] = useState("Test mobile wallet approval");

  // Expanded EIP-681 QR request ID
  const [qrRequestId, setQrRequestId] = useState<string | null>(null);
  const [pushingId, setPushingId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const data = await fetchCryptoState();
    setState(data);
    if (data) {
      setProjectId((prev) => (prev === "" ? data.walletconnect_project_id : prev));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const stop = startCryptoPaymentWatcher((next) => {
      setState(next);
      setProjectId((prev) => (prev === "" ? next.walletconnect_project_id : prev));
      setLoading(false);
    });
    return stop;
  }, []);

  const toggleChain = (id: CryptoChainId) => {
    setChains((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((c) => c !== id) : prev;
      }
      return [...prev, id];
    });
  };

  const onSaveProjectId = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const ok = await updateCryptoConfig({ walletconnect_project_id: projectId.trim() });
    setBusy(false);
    if (!ok) {
      setError("Could not save WalletConnect Project ID.");
      return;
    }
    setNotice("WalletConnect Project ID saved locally.");
    await reload();
  };

  const onToggleAutoPush = async () => {
    if (!state) return;
    setBusy(true);
    setError(null);
    const ok = await updateCryptoConfig({ auto_push_to_mobile: !state.auto_push_to_mobile });
    setBusy(false);
    if (!ok) {
      setError("Could not update auto-push setting.");
      return;
    }
    await reload();
  };

  const onPairMobileWallet = async () => {
    const pid = projectId.trim() || state?.walletconnect_project_id.trim() || "";
    if (!pid) {
      setError("Enter your free WalletConnect Project ID first (cloud.reown.com) to pair Trust Wallet or MetaMask.");
      return;
    }
    if (pid !== state?.walletconnect_project_id) {
      await updateCryptoConfig({ walletconnect_project_id: pid });
    }
    setPairing(true);
    setPairingUri(null);
    setError(null);
    setNotice(null);
    try {
      const res = await pairMobileWallet(pid, chains, (uri) => setPairingUri(uri));
      await saveCryptoWallet({
        label: res.peerName,
        address: res.address,
        wallet_app: res.walletApp,
        chains: res.chains,
        is_default: (state?.wallets.length ?? 0) === 0,
        wc_topic: res.topic,
        wc_peer_name: res.peerName,
      });
      setPairingUri(null);
      setNotice(`Paired ${res.peerName} (${shortAddress(res.address)}) — mobile push approvals are live.`);
      await reload();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mobile wallet pairing failed.");
    } finally {
      setPairing(false);
    }
  };

  const onAddManualWallet = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!label.trim() || !address.trim()) {
      setError("Enter both a wallet label and a 0x Web3 address.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await saveCryptoWallet({
        label: label.trim(),
        address: address.trim(),
        wallet_app: walletApp,
        chains,
      });
      setLabel("");
      setAddress("");
      setNotice("Web3 wallet saved to your Profile.");
      await reload();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save Web3 wallet.");
    } finally {
      setBusy(false);
    }
  };

  const onRemoveWallet = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await removeCryptoWallet(id);
      await reload();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove wallet.");
    } finally {
      setBusy(false);
    }
  };

  const onPushToPhone = async (req: CryptoPaymentRequest) => {
    if (!state) return;
    const wallet = state.wallets.find((w) => w.id === req.wallet_id);
    if (!state.walletconnect_project_id.trim() || !wallet?.wc_topic) {
      setQrRequestId(req.id);
      setNotice("Wallet not paired via WalletConnect yet — scan the EIP-681 QR code below or pair Trust / MetaMask above.");
      return;
    }
    setPushingId(req.id);
    setError(null);
    setNotice(`Sent push notification to ${wallet.wc_peer_name || wallet.label} — approve on your phone.`);
    try {
      const outcome = await pushPaymentToMobileWallet(state.walletconnect_project_id, wallet.wc_topic, req);
      if (outcome.status === "submitted") {
        setNotice(`Signed and broadcast on ${chainMeta(req.chain).name}.`);
      } else if (outcome.status === "rejected") {
        setNotice("Payment was rejected in your mobile wallet.");
      } else if (outcome.error) {
        setError(outcome.error);
      }
      await reload();
    } finally {
      setPushingId(null);
    }
  };

  const onPrepareTest = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await prepareCryptoPayment({
        chain: testChain,
        to: testTo.trim(),
        amount: testAmount.trim(),
        asset: testAsset.trim(),
        merchant: "Watchman Test",
        reason: testReason.trim(),
      });
      setShowTestPrepare(false);
      setNotice("Prepared payment queued. If WalletConnect is paired with Auto-push ON, check your phone notification.");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prepare payment.");
    } finally {
      setBusy(false);
    }
  };

  if (loading && !state) return null;

  const activeChainMeta = chainMeta(testChain);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-semibold text-content">Crypto payments (Web3)</h3>
          <p className="text-[11px] text-content/55">
            Add your public 0x address for BNB, ETH, Polygon, and Base. AI prepares the transaction and Watchman sends the approval notification straight to Trust Wallet or MetaMask on your phone — private keys never leave your mobile wallet.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onToggleAutoPush()}
          disabled={busy || !state}
          className="flex shrink-0 items-center gap-2 rounded-sm border border-content/15 bg-content/4 px-2.5 py-1.5 text-[11px] font-medium text-content/80 hover:bg-content/8"
        >
          <span>Auto-push to phone</span>
          <span
            className={`inline-flex h-4 w-7 items-center rounded-sm p-0.5 transition-colors ${
              state?.auto_push_to_mobile ? "bg-accent" : "bg-content/20"
            }`}
          >
            <span
              className={`size-3 rounded-[2px] bg-white transition-transform ${
                state?.auto_push_to_mobile ? "translate-x-3" : "translate-x-0"
              }`}
            />
          </span>
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11px] text-red-400">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-500">
          {notice}
        </div>
      )}

      {/* 1. WalletConnect v2 Mobile Push Bridge */}
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <WalletAppLogo app="walletconnect" />
            <div>
              <div className="text-[12px] font-medium text-content">Mobile wallet push approvals (WalletConnect v2)</div>
              <div className="text-[11px] text-content/50">
                Pair Trust Wallet or MetaMask once so AI-prepared payments trigger a native push notification on your phone.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <WalletAppLogo app="trust" />
            <WalletAppLogo app="metamask" />
          </div>
        </div>

        <form onSubmit={(e) => void onSaveProjectId(e)} className="flex flex-wrap items-center gap-2">
          <SecretInput
            revealLabel="WalletConnect Project ID"
            alwaysMask={false}
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            placeholder="WalletConnect / Reown Project ID (free at cloud.reown.com)"
            wrapperClassName="min-w-[240px] flex-1"
            className="w-full rounded-sm border border-content/15 bg-surface px-2.5 py-1.5 font-mono text-[11px] text-content placeholder:font-sans placeholder:text-content/35"
          />
          <button type="submit" disabled={busy} className="btn btn-xs">
            Save ID
          </button>
          <button
            type="button"
            disabled={pairing || busy}
            onClick={() => void onPairMobileWallet()}
            className="btn btn-primary btn-xs"
          >
            {pairing ? "Waiting for phone…" : "Pair Trust / MetaMask"}
          </button>
        </form>

        {pairingUri && (
          <div className="rounded-md border border-content/12 bg-surface p-3 flex flex-wrap items-center gap-4">
            <QrCode text={pairingUri} size={148} label="Scan with Trust Wallet or MetaMask to pair" />
            <div className="min-w-[200px] flex-1 space-y-2">
              <div className="text-[12px] font-medium text-content">Scan with Trust Wallet or MetaMask</div>
              <p className="text-[11px] leading-relaxed text-content/55">
                Open your mobile wallet, tap the WalletConnect scanner, and approve BNB, ETH, Polygon, and Base. Make sure notifications are enabled in your wallet app so payment requests wake your phone.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <a
                  href={walletDeepLink("trust", pairingUri)}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-xs inline-flex items-center gap-1.5"
                >
                  <WalletAppLogo app="trust" className="size-3.5" />
                  <span>Open Trust Wallet</span>
                </a>
                <a
                  href={walletDeepLink("metamask", pairingUri)}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-xs inline-flex items-center gap-1.5"
                >
                  <WalletAppLogo app="metamask" className="size-3.5" />
                  <span>Open MetaMask</span>
                </a>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(pairingUri);
                    setNotice("Copied WalletConnect URI.");
                  }}
                  className="btn btn-xs"
                >
                  Copy URI
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPairingUri(null);
                    setPairing(false);
                  }}
                  className="btn btn-xs text-content/55"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 2. Saved Web3 Wallets & Add 0x Address */}
      <div className="rounded-md border border-content/10 bg-content/3 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[12px] font-medium text-content">Your Web3 addresses</div>
            <div className="text-[11px] text-content/50">
              Saved addresses are masked from cloud AI as <code className="text-accent">{"{{CRYPTO_WALLET_1}}"}</code>. Supported networks: BNB, ETH, Polygon, Base.
            </div>
          </div>
          <div className="flex items-center gap-2">
            {CRYPTO_CHAINS.map((c) => (
              <ChainLogo key={c.id} chain={c.id} className="size-4" />
            ))}
          </div>
        </div>

        {(state?.wallets ?? []).length > 0 && (
          <div className="space-y-1.5">
            {state!.wallets.map((w) => (
              <div
                key={w.id}
                className="flex items-center justify-between gap-3 rounded-md border border-content/10 bg-surface px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <WalletAppLogo app={w.wallet_app} className="size-3.5" />
                    <span className="text-[12px] font-medium text-content">
                      <PrivateText value={w.label} label="wallet label" showEye />
                    </span>
                    <code className="rounded-sm bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">
                      {w.token}
                    </code>
                    {w.is_default && (
                      <span className="text-[10px] font-medium text-content/50">Default</span>
                    )}
                    {w.wc_topic ? (
                      <span className="text-[10px] font-medium text-emerald-500">
                        Push paired ({w.wc_peer_name || "WalletConnect"})
                      </span>
                    ) : (
                      <span className="text-[10px] text-content/45">QR / deep-link fallback</span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-content/55">
                    <span className="font-mono">
                      <PrivateText value={shortAddress(w.address)} label="wallet address" showEye />
                    </span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1.5">
                      {w.chains.map((cid) => (
                        <span key={cid} className="inline-flex items-center gap-1 text-[10px] uppercase text-content/65">
                          <ChainLogo chain={cid} className="size-3" />
                          {chainMeta(cid).shortLabel}
                        </span>
                      ))}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onRemoveWallet(w.id)}
                  disabled={busy}
                  aria-label={`Remove ${w.label}`}
                  className="rounded-sm p-1 text-content/40 hover:bg-red-500/10 hover:text-red-400"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={(e) => void onAddManualWallet(e)} className="grid grid-cols-1 gap-2 border-t border-content/10 pt-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] text-content/60">Wallet label</label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="My Trust Wallet"
              className="w-full rounded-sm border border-content/15 bg-surface px-2.5 py-1.5 text-[12px] text-content placeholder:text-content/35"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-content/60">Mobile wallet app</label>
            <select
              value={walletApp}
              onChange={(e) => setWalletApp(e.target.value as MobileWalletApp)}
              className="w-full rounded-sm border border-content/15 bg-surface px-2.5 py-1.5 text-[12px] text-content"
            >
              {MOBILE_WALLET_APPS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] text-content/60">Public Web3 address (0x... — never paste a seed phrase or private key)</label>
            <SecretInput
              revealLabel="Web3 address"
              alwaysMask={false}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="0x71C7656EC7ab88b098defB751B7401B5f6d8976F"
              className="w-full rounded-sm border border-content/15 bg-surface px-2.5 py-1.5 font-mono text-[12px] text-content placeholder:text-content/35"
            />
          </div>
          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {CRYPTO_CHAINS.map((c) => {
                const active = chains.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => toggleChain(c.id)}
                    className={`inline-flex items-center gap-1.5 rounded-sm border px-2 py-1 text-[11px] transition-colors ${
                      active
                        ? "border-accent/50 bg-accent/10 text-content"
                        : "border-content/12 bg-surface text-content/45"
                    }`}
                  >
                    <ChainLogo chain={c.id} className="size-3.5" />
                    <span>{c.shortLabel}</span>
                  </button>
                );
              })}
            </div>
            <button type="submit" disabled={busy} className="btn btn-primary btn-xs inline-flex items-center gap-1">
              <Plus className="size-3" />
              <span>Add wallet</span>
            </button>
          </div>
        </form>
      </div>

      {/* 3. AI-Prepared Payment Approvals Queue */}
      <div className="rounded-md border border-content/10 bg-content/3 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[12px] font-medium text-content">Prepared crypto payments</div>
            <div className="text-[11px] text-content/50">
              AI prepares transfers via <code className="text-accent">POST /v1/memory/privacy/crypto/prepare</code>; you review and sign on your phone.
            </div>
          </div>
          {(state?.wallets.length ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => setShowTestPrepare((v) => !v)}
              className="btn btn-xs"
            >
              {showTestPrepare ? "Close test" : "Prepare test tx"}
            </button>
          )}
        </div>

        {showTestPrepare && (
          <form onSubmit={(e) => void onPrepareTest(e)} className="rounded-md border border-content/12 bg-surface p-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[10px] text-content/55">Network</label>
              <select
                value={testChain}
                onChange={(e) => {
                  const next = e.target.value as CryptoChainId;
                  setTestChain(next);
                  setTestAsset(chainMeta(next).nativeSymbol);
                }}
                className="w-full rounded-sm border border-content/15 bg-content/3 px-2 py-1 text-[11px] text-content"
              >
                {CRYPTO_CHAINS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-content/55">Asset</label>
              <select
                value={testAsset}
                onChange={(e) => setTestAsset(e.target.value)}
                className="w-full rounded-sm border border-content/15 bg-content/3 px-2 py-1 text-[11px] text-content"
              >
                {activeChainMeta.popularAssets.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-content/55">Amount</label>
              <input
                type="text"
                value={testAmount}
                onChange={(e) => setTestAmount(e.target.value)}
                placeholder="0.001"
                className="w-full rounded-sm border border-content/15 bg-content/3 px-2 py-1 font-mono text-[11px] text-content"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[10px] text-content/55">Recipient 0x address</label>
              <input
                type="text"
                value={testTo}
                onChange={(e) => setTestTo(e.target.value)}
                placeholder="0x..."
                className="w-full rounded-sm border border-content/15 bg-content/3 px-2 py-1 font-mono text-[11px] text-content"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-content/55">Reason</label>
              <input
                type="text"
                value={testReason}
                onChange={(e) => setTestReason(e.target.value)}
                className="w-full rounded-sm border border-content/15 bg-content/3 px-2 py-1 text-[11px] text-content"
              />
            </div>
            <div className="sm:col-span-3 flex justify-end">
              <button type="submit" disabled={busy} className="btn btn-primary btn-xs">
                Prepare payment
              </button>
            </div>
          </form>
        )}

        {(state?.requests ?? []).length === 0 ? (
          <p className="text-[11px] text-content/45">
            No prepared crypto payments yet. When AI prepares a BNB, ETH, Polygon, or Base payment, it appears here and pushes straight to your paired mobile wallet.
          </p>
        ) : (
          <div className="space-y-2">
            {state!.requests.slice(0, 8).map((req) => {
              const st = statusLabel(req.status);
              const meta = chainMeta(req.chain);
              const openQr = qrRequestId === req.id;
              const isActionable = req.status === "pending_wallet_approval" || req.status === "failed";
              return (
                <div
                  key={req.id}
                  className="rounded-md border border-content/10 bg-surface px-3 py-2.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <ChainLogo chain={req.chain} className="size-4" />
                        <span className="text-[12px] font-semibold text-content">
                          {req.amount} {req.asset}
                        </span>
                        <span className="text-[11px] text-content/50">on {meta.name}</span>
                        <span className={`text-[10px] font-medium ${st.tone}`}>{st.text}</span>
                      </div>
                      <div className="mt-1 text-[11px] text-content/60">
                        To{" "}
                        <code className="font-mono text-content/80">
                          <PrivateText value={shortAddress(req.to_address)} label="recipient address" showEye />
                        </code>
                        {req.merchant ? ` · ${req.merchant}` : ""}
                        {req.reason ? ` — ${req.reason}` : ""}
                      </div>
                      {req.tx_hash && (
                        <div className="mt-1 text-[10px]">
                          <a
                            href={req.explorer_url || `${meta.explorerTxPrefix}${req.tx_hash}`}
                            onClick={(event) => {
                              event.preventDefault();
                              void openLink(req.explorer_url || `${meta.explorerTxPrefix}${req.tx_hash}`);
                            }}
                            className="font-mono text-accent underline"
                          >
                            tx: {shortAddress(req.tx_hash)}
                          </a>
                        </div>
                      )}
                      {req.error && (
                        <div className="mt-1 text-[10px] text-red-400">{req.error}</div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 border-t border-content/10 pt-2">
                    {isActionable && (
                      <button
                        type="button"
                        disabled={pushingId === req.id}
                        onClick={() => void onPushToPhone(req)}
                        className="btn btn-primary btn-xs"
                      >
                        {pushingId === req.id ? "Waiting for mobile wallet…" : "Push to mobile wallet"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setQrRequestId(openQr ? null : req.id)}
                      className="btn btn-xs"
                    >
                      {openQr ? "Hide QR" : "QR / Pay URI"}
                    </button>
                    {isActionable && (
                      <button
                        type="button"
                        onClick={async () => {
                          await updateCryptoRequestStatus(req.id, { status: "cancelled" });
                          await reload();
                        }}
                        className="btn btn-xs text-content/55"
                      >
                        Cancel
                      </button>
                    )}
                  </div>

                  {openQr && (
                    <div className="flex flex-wrap items-center gap-3 border-t border-content/10 pt-2">
                      <QrCode text={req.eip681_uri} size={132} label={`EIP-681 payment QR for ${req.amount} ${req.asset}`} />
                      <div className="min-w-[180px] flex-1 space-y-1.5">
                        <div className="text-[11px] font-medium text-content">Scan with Trust Wallet or MetaMask</div>
                        <div className="break-all font-mono text-[10px] text-content/55">{req.eip681_uri}</div>
                        <a href={req.eip681_uri} className="btn btn-xs inline-block">
                          Open wallet link
                        </a>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
