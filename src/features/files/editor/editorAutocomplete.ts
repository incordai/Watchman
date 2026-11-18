// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { autocompletion } from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";

export const editorAutocomplete: Extension = autocompletion({
  activateOnTyping: true,
  selectOnOpen: true,
  defaultKeymap: true,
});
