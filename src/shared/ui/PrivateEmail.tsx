// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { PrivateText } from "./PrivateText";

/**
 * With privacy masking on, keep account emails private in screenshots until
 * explicitly revealed; otherwise show them as plain text.
 */
export function PrivateEmail({ email }: { email: string }) {
  return <PrivateText value={email} label="email" />;
}
