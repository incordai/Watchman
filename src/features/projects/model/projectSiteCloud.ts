// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke, isTauri } from "@tauri-apps/api/core";
import { CLOUD_ORIGIN } from "../../../config/engineApi";

export type PublishedSiteStatus = {
  folder: string;
  slug: string;
  url: string;
  customDomain: string | null;
  localPort: number;
  connected: boolean;
  lastError: string | null;
};

export type SiteCloudClient = {
  publish: (args: {
    folder: string;
    slug: string;
    localPort: number;
    projectName?: string;
    customDomain?: string;
    gatewayBase?: string;
  }) => Promise<PublishedSiteStatus>;
  unpublish: (folder: string) => Promise<void>;
  status: (folder: string) => Promise<PublishedSiteStatus | null>;
};

export const tauriSiteCloud: SiteCloudClient = {
  async publish({ folder, slug, localPort, projectName, customDomain, gatewayBase }) {
    if (!isTauri()) {
      throw new Error("Live public links are available in the Watchman desktop app.");
    }
    return invoke<PublishedSiteStatus>("project_site_publish", {
      folder,
      slug,
      localPort,
      projectName: projectName ?? null,
      customDomain: customDomain?.trim() ? customDomain.trim() : null,
      gatewayBase: gatewayBase ?? CLOUD_ORIGIN,
    });
  },
  async unpublish(folder) {
    if (!isTauri()) return;
    await invoke("project_site_unpublish", { folder });
  },
  async status(folder) {
    if (!isTauri()) return null;
    try {
      return await invoke<PublishedSiteStatus | null>("project_site_tunnel_status", { folder });
    } catch {
      return null;
    }
  },
};
