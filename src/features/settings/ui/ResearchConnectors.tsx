// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { CONNECTOR_SOURCES, type ConnectorSource, type ResearchSettings } from "../../chat/model/research/researchSettings";
import { SOURCE_NAMES } from "../../chat/model/research/types";
import { connectorLimits } from "../../spaces/model/connectorLimits";
import { ACCOUNT_RISK_NOTE, listConnectors, type Connector } from "../../spaces/model/connectors";
import { Group, Row, Select } from "./settingsControls";

/*
 * Settings › Research › Accounts: which connector (Settings › Connectors,
 * spaces/model/connectors.ts) research reads Reddit, X and GitHub through,
 * or none for the public route. Only the connector's id is kept
 * (research/researchSettings.ts `connectors`); its secrets stay with
 * src-tauri/src/connectors.rs. Each choice shows that connector's limits, and
 * the account-risk note when it reads the site as the user. LinkedIn,
 * Facebook, Instagram and TikTok are not offered. Rendered by ResearchSettings.tsx.
 */

const NONE = "none";

const NO_CONNECTOR: Record<ConnectorSource, string> = {
  reddit: "None: Reddit's public pages",
  x: "None: X is not searched",
  github: "None: GitHub's public search",
};

function useConnectors(): Connector[] {
  const [connectors, setConnectors] = useState<Connector[]>([]);
  useEffect(() => {
    let live = true;
    listConnectors()
      .then((list) => live && setConnectors(list))
      .catch(() => live && setConnectors([]));
    return () => {
      live = false;
    };
  }, []);
  return connectors;
}

export function ResearchConnectors({
  settings,
  save,
}: {
  settings: ResearchSettings;
  save: (next: ResearchSettings) => void;
}) {
  const connectors = useConnectors();
  return (
    <Group
      title="Accounts"
      description="Read Reddit, X and GitHub through a connector from Settings › Connectors: your own log-in, or the site's API with your keys. With none, research reads the public pages."
    >
      {CONNECTOR_SOURCES.map((site) => {
        const mine = connectors.filter((c) => c.kind === site);
        const chosen = mine.find((c) => c.id === settings.connectors[site]);
        const limits = chosen ? connectorLimits(site, chosen.auth) : null;
        const notes = [
          chosen ? (limits?.words ?? "") : mine.length ? "" : "No connector for this site yet: add one in Settings › Connectors.",
          chosen?.auth === "login-window" ? ACCOUNT_RISK_NOTE : "",
        ].filter(Boolean);
        return (
          <Row
            key={site}
            id={`research-connector-${site}`}
            label={SOURCE_NAMES[site]}
            description={notes.join(" ") || undefined}
          >
            <Select
              label={`${SOURCE_NAMES[site]} connector for research`}
              value={chosen?.id ?? NONE}
              options={[
                { value: NONE, label: NO_CONNECTOR[site] },
                ...mine.map((c) => ({ value: c.id, label: `${c.label}${c.auth === "api" ? " (API)" : c.auth === "login-window" ? " (my account)" : ""}` })),
              ]}
              onChange={(value) => {
                const next = { ...settings.connectors };
                if (value === NONE) delete next[site];
                else next[site] = value;
                save({ ...settings, connectors: next });
              }}
            />
          </Row>
        );
      })}
    </Group>
  );
}
