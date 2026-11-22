// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { HARNESS_TITLE } from "../../sessions/model/session";
import { useActiveCli } from "../../providers/model/activeCli";

/**
 * WHICH CLI A SETTING FOLLOWS, by name (the owner, 2026-11-22: the last CLI picked in any composer is the one every background
 * job uses; Settings says so on each row and never shows "Default"). `activeCliWords` is the sentence, `ActiveCliNote` the
 * element, kept current as the owner picks another CLI.
 */
export function activeCliWords(what: string, name: string | null): string {
  return name
    ? `${what} follows ${name}, the last CLI you picked in a conversation or chat, on that CLI's models set here.`
    : `${what} follows the agent you work with until you pick a CLI in a conversation or chat; then it follows that one.`;
}

export function ActiveCliNote({ what }: { what: string }) {
  const cli = useActiveCli();
  return (
    <p data-follows-active-cli={cli ?? "none"} className="px-1 text-[12px] text-content/60">
      {activeCliWords(what, cli ? HARNESS_TITLE[cli] : null)}
    </p>
  );
}
