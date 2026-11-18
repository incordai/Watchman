// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ConnectorAuth, ConnectorKind } from "./connectors";

/*
 * Each research-capable connector's limits, by the way it signs in, in plain
 * words for the connector dialog and Settings › Research, and the window its
 * search can reach (the memory engine, which reads X with the access Settings
 * › Research copies into it, cuts the window to it and says so). Figures from
 * each provider's docs, read 2026-11-02:
 *   GitHub  docs.github.com/en/rest/search/search: search 30 requests a minute
 *           with a token, 10 without.
 *   X       docs.x.com/x-api/posts/search/introduction: recent search covers the
 *           last 7 days; docs.x.com/x-api/fundamentals/rate-limits: 450 requests
 *           per 15 minutes per app; usage billed per use.
 *   Reddit  Reddit's 2023 Data API announcement (r/redditdev, r/modnews): the free
 *           tier allows 100 queries a minute per OAuth client id; not confirmed
 *           on a current Reddit page, so said as announced.
 * A site read through "My account" publishes no limit for that: the site
 * decides, and may slow or lock an account that looks automated.
 */

export type ConnectorLimits = { words: string; maxDays: number | null };

const ACCOUNT: ConnectorLimits = {
  words: "No published limit for reading as you: the site decides, and may slow or lock an account that looks automated.",
  maxDays: null,
};

const LIMITS: Partial<Record<ConnectorKind, Partial<Record<ConnectorAuth, ConnectorLimits>>>> = {
  github: {
    token: { words: "With a token, GitHub allows 30 searches a minute (10 without one).", maxDays: null },
  },
  x: {
    "login-window": ACCOUNT,
    api: {
      words: "The X API's recent search covers the last 7 days, 450 requests per 15 minutes per app; X bills per use.",
      maxDays: 7,
    },
  },
  reddit: {
    "login-window": ACCOUNT,
    api: {
      words: "Reddit's free API tier allows 100 requests a minute per app (as Reddit announced in 2023), for non-commercial use.",
      maxDays: null,
    },
  },
};

/** The connector's limits for the way it signs in, or null for a kind research doesn't use. */
export function connectorLimits(kind: ConnectorKind, auth: ConnectorAuth): ConnectorLimits | null {
  return LIMITS[kind]?.[auth] ?? null;
}
