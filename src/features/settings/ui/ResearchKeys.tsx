// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Fragment } from "react";
import { RESEARCH_KEY_SOURCES, researchKeyStore } from "../../chat/model/research/savedKeys";
import { Group, Row } from "./settingsControls";
import { KeyRows } from "./ResearchWebSearch";

/*
 * Settings › Research › Research keys: the free keys of the research sources
 * the memory engine reads for every agent (its `research` tool, and
 * `watchman app research`, chat/model/research/agentResearch.ts). Semantic
 * Scholar needs one; OpenAlex works without one on a small shared budget.
 * Saved to the OS credential store through provider_keys.rs, and copied into
 * the engine, which makes the request (src-tauri/src/research_engine.rs, run
 * by KeyRows after a save); never read back here. The GitHub sign-in for
 * repository search is the GitHub connector under Accounts. Rendered by
 * ResearchSettings.tsx.
 */

export function ResearchKeys() {
  return (
    <Group
      title="Research keys"
      description="Free keys for the paper sources coding agents search through Watchman, and for the model benchmark the orchestrator prices its tasks from. Each is kept in your system's credential store and sent only to its own service. GitHub repository search uses the GitHub connector picked under Accounts, for a higher limit."
    >
      {RESEARCH_KEY_SOURCES.map((source) => (
        <Fragment key={source.id}>
          <Row label={source.name} description={`${source.note} Get one at ${source.keysAt}`} />
          <KeyRows store={researchKeyStore(source.id)} name={source.name} fields={source.fields} />
        </Fragment>
      ))}
    </Group>
  );
}
