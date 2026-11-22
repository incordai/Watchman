// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef } from "react";
import { groupToRegister, registerGroup, withGroupMemoryId } from "../model/chatGroups";
import type { ChatState } from "../model/chatStore";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";

/** Chat groups being registered now, so two renders never register one twice. */
const registering = new Set<string>();

/** The page's own reads and writes of its stored chats, and the key of its group-memory card. */
export interface GroupMemoryPage {
  load: () => ChatState;
  save: (change: (s: ChatState) => ChatState) => void;
  key: string;
}

/**
 * A group other than Personal gets its own memory the first time it is open
 * in the Chat window (`ChatPage.tsx`, only when `chatWindow`): the engine
 * registers it (`model/chatGroups.ts` registerGroup), and its chats saved
 * before then move into it. Runs once per group, not per render; `page` is
 * this render's helpers. Siblings: a rename or removal of a group moves its
 * memory from `ChatPage`'s workspace picker (renameGroupMemory,
 * moveGroupChatsToPersonal).
 */
export function useGroupMemory(chatWindow: boolean, state: ChatState, page: GroupMemoryPage): void {
  const groupPending = chatWindow ? groupToRegister(state) : null;
  const groupId = groupPending?.id;
  const groupName = groupPending?.name;
  const latest = useRef<GroupMemoryPage>(page);
  latest.current = page;
  useEffect(() => {
    if (!groupId || groupName === undefined || registering.has(groupId)) return;
    const group = { id: groupId, name: groupName };
    const now = latest.current;
    registering.add(group.id);
    registerGroup(now.load(), group)
      .then(({ memoryId, failed }) => {
        now.save((s) => withGroupMemoryId(s, group.id, memoryId));
        if (failed.length) {
          reportError(
            now.key,
            `Some chats stayed in Personal's memory`,
            {
              say: `Some chats could not move into "${group.name}"'s memory. They are still kept in Personal's memory, so nothing is lost.`,
              details: failed.join(", "),
            },
          );
        } else {
          clearError(now.key);
        }
      })
      .catch((reason: unknown) =>
        reportError(
          now.key,
          `Couldn't give "${group.name}" a memory of its own`,
          {
            say: "This group's chats are not saved to memory until it has a memory of its own. Open the group again to try again.",
            details: reasonText(reason),
          },
        ),
      )
      .finally(() => registering.delete(group.id));
  }, [groupId, groupName]);
}
