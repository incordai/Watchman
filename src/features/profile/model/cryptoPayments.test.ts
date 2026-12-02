// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  chainMeta,
  CRYPTO_CHAINS,
  shortAddress,
  walletDeepLink,
} from "./cryptoPayments";

describe("cryptoPayments helpers", () => {
  it("supports BNB, ETH, Polygon, and Base with exact CAIP-2 IDs", () => {
    const ids = CRYPTO_CHAINS.map((c) => c.id);
    expect(ids).toEqual(["bnb", "eth", "polygon", "base"]);
    expect(chainMeta("bnb").caip2).toBe("eip155:56");
    expect(chainMeta("eth").caip2).toBe("eip155:1");
    expect(chainMeta("polygon").caip2).toBe("eip155:137");
    expect(chainMeta("base").caip2).toBe("eip155:8453");
  });

  it("masks 0x addresses safely for display", () => {
    expect(shortAddress("0x71C7656EC7ab88b098defB751B7401B5f6d8976F")).toBe("0x71C7…976F");
  });

  it("builds WalletConnect deep links for Trust Wallet and MetaMask", () => {
    const uri = "wc:abc123@2?relay-protocol=irn&symKey=deadbeef";
    expect(walletDeepLink("trust", uri)).toContain("https://link.trustwallet.com/wc?uri=");
    expect(walletDeepLink("metamask", uri)).toContain("https://metamask.app.link/wc?uri=");
  });
});
