// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Suspense, useEffect } from "react";
import { registerBuiltinHarnesses } from "../integrations/harness";
import { startCryptoPaymentWatcher } from "../features/profile/model/cryptoPayments";
import type { AppProps } from "./workspace/workspaceTypes";
import { useWorkspaceController } from "./workspace/useWorkspaceController";
import { WorkspaceShell } from "./workspace/WorkspaceShell";

// The workspace's pure session and tab helpers live in workspaceSessionModel.ts;
// `modelChangeRunners` stays importable from here.
export { modelChangeRunners } from "./workspaceSessionModel";

// Register capabilities before composer hooks choose their discovery strategy.
registerBuiltinHarnesses();

export default function App(props: AppProps) {
  return (
    <Suspense fallback={null}>
      <Workspace {...props} />
    </Suspense>
  );
}

function Workspace(props: AppProps) {
  const model = useWorkspaceController(props);
  useEffect(() => startCryptoPaymentWatcher(), []);
  return <WorkspaceShell model={model} />;
}
