// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "./memoryEngine";

/*
 * Connecting GitHub (Settings › Auditor › GitHub, `automations/ui/builtin/GithubConnect.tsx`), the way every user of
 * the app does it, the owner included: GitHub's device flow, no key. The engine runs the flow and keeps the sign-in
 * on this computer (engine `guard/github_signin.rs`); this file reads its routes (`config/engineApi.ts` `github`).
 * A token is never answered, so none is read here: the page shows who is connected and, while a sign-in waits, the
 * code the user types at GitHub.
 *
 * The auditor then opens one GitHub issue per confirmed finding on the signed-in user's behalf, and Insi opens its
 * draft pull requests the same way, on repositories where the Incord GitHub App is installed.
 */

/** What the user types at GitHub, and where. */
export type GithubCode = {
  userCode: string;
  verificationUri: string;
  /** Seconds the code lasts. */
  expiresIn: number;
  /** Seconds between polls. */
  interval: number;
};

export type GithubStatus = {
  /** The engine knows the app's client id; without it GitHub is off unless a token/CLI is connected. */
  clientIdSet: boolean;
  connected: boolean;
  /** Who is connected. */
  login: string | null;
  /** How GitHub is connected: `"app"`, `"connector"`, `"gh_cli"`, or `"env"`. */
  source?: string | null;
  /** A sign-in waiting for its code (a reloaded page shows it again). */
  signin: GithubCode | null;
  /** Where the app is installed on the user's repositories, when the engine knows it. */
  installUrl: string | null;
  /** Why the stored sign-in cannot be read. */
  error: string | null;
};

export type GithubPoll =
  | { status: "pending"; interval: number; slowDown: boolean }
  | { status: "connected"; login: string }
  | { status: "expired" }
  | { status: "denied" }
  | { status: "failed"; reason: string };

const text = (value: unknown) => (typeof value === "string" ? value : "");
const textOrNull = (value: unknown) => (typeof value === "string" && value ? value : null);
const seconds = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;

/** A code as the engine answers it; null when it names no code to type. */
export function parseGithubCode(value: unknown): GithubCode | null {
  const v = record(value);
  const userCode = text(v.user_code);
  const verificationUri = text(v.verification_uri);
  if (!userCode || !verificationUri) return null;
  return { userCode, verificationUri, expiresIn: seconds(v.expires_in, 900), interval: seconds(v.interval, 5) };
}

export function parseGithubStatus(value: unknown): GithubStatus {
  const v = record(value);
  const source = textOrNull(v.source);
  return {
    clientIdSet: v.client_id_set === true,
    connected: v.connected === true,
    login: textOrNull(v.login),
    ...(source ? { source } : {}),
    signin: parseGithubCode(v.signin),
    installUrl: textOrNull(v.install_url),
    error: textOrNull(v.error),
  };
}

export function parseGithubPoll(value: unknown): GithubPoll {
  const v = record(value);
  switch (v.status) {
    case "pending":
      return { status: "pending", interval: seconds(v.interval, 5), slowDown: v.slow_down === true };
    case "connected":
      return { status: "connected", login: text(v.login) };
    case "expired":
      return { status: "expired" };
    case "denied":
      return { status: "denied" };
    default:
      return { status: "failed", reason: text(v.reason) || "GitHub did not answer the sign-in." };
  }
}

export const fetchGithubStatus = async () => parseGithubStatus(await engineJson(ENGINE_API.github.status));

/** Begin a sign-in. Throws with the engine's reason (no client id set, device sign-in not enabled for the app). */
export async function startGithubSignin(): Promise<GithubCode> {
  const code = parseGithubCode(await engineJson(ENGINE_API.github.start, { json: {} }));
  if (!code) throw new Error("GitHub gave no code to type.");
  return code;
}

export const pollGithubSignin = async () => parseGithubPoll(await engineJson(ENGINE_API.github.poll, { json: {} }));

export const disconnectGithub = async () => {
  await engineJson(ENGINE_API.github.disconnect, { json: {} });
};

/** Connect with a Personal Access Token (shared across Auditor, Insi, Research, and Connectors). */
export const saveGithubToken = async (token: string): Promise<string> => {
  const v = record(await engineJson(ENGINE_API.github.token, { json: { token } }));
  return text(v.login) || "connected";
};
