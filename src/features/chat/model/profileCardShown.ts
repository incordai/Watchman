// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Whether the Chat page shows the "tell us your name" card (`ChatPage.tsx`, `ProfileCard` from
 * `profile/ui/ProfileForm.tsx`): only while no profile is saved, the owner has not closed it, and the open chat has
 * no messages yet. The owner, 2026-11-21: it stayed fixed in the chat window after chatting had started; it belongs
 * on a new chat and goes away as soon as the owner starts chatting.
 */
export function profileCardShown(
  profileStatus: string,
  dismissed: boolean,
  messageCount: number,
  scopeKey = "chat",
): boolean {
  return scopeKey === "chat" && profileStatus === "none" && !dismissed && messageCount === 0;
}
