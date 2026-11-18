// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../config/engineApi";
import { appLog } from "../../../shared/appLog";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import {
  PROVIDER_ACCOUNT_PROVIDERS,
  providerAccounts,
  type ProviderAccount,
} from "./providerAccounts";

/**
 * Hand an account's own config folder to the memory engine, which installs
 * Incord into it: hooks, memory server, rules, and for Codex the hook trust
 * (engine `POST /v1/memory/providers/{id}/profiles`). A second account runs its
 * CLI with a folder of its own (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`), and that
 * folder had none of it, so its sessions got no memory, guard or code (the
 * owner, 2026-10-26: "it should auto-run when a new account is added").
 * The default account's folder is the engine's own to set up. The outcome is
 * logged either way (`watchman.log`), never silent.
 */
export async function registerAccountFolder(account: ProviderAccount): Promise<boolean> {
  if (account.isDefault) return true;
  try {
    const dir = await invoke<string | null>("provider_account_folder", {
      provider: account.provider,
      accountId: account.id,
    });
    if (!dir) return true;
    const answer = record(
      await engineJson(ENGINE_API.memory.providerProfiles(account.provider), { json: { dir } }),
    );
    const failed = list(answer.steps)
      .map(record)
      .filter((step) => step.status === "failed")
      .map((step) => `${String(step.label)}: ${String(step.detail)}`);
    appLog(
      failed.length ? "account.setup_failed" : "account.setup",
      `${account.provider} ${account.id} ${dir}${failed.length ? ` — ${failed.join("; ")}` : ""}`,
    );
    return failed.length === 0;
  } catch (error) {
    appLog("account.setup_failed", `${account.provider} ${account.id}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Every named account of every provider that has accounts, as at app start. */
export async function registerAllAccountFolders(): Promise<void> {
  for (const provider of PROVIDER_ACCOUNT_PROVIDERS) {
    for (const account of providerAccounts(provider)) {
      await registerAccountFolder(account);
    }
  }
}
