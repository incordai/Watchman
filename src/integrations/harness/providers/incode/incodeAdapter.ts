import {
  bindIncodeSession,
  cancelIncodeTurn,
  forgetIncodeSession,
  respondIncodeApproval,
  sendIncodeTurn,
  steerIncodeTurn,
  stopIncodeSession,
} from "./incode";
import { refreshIncodeCatalog } from "./incodeCatalog";
import { runIncodeTextPrompt, stopIncodeTextPrompt } from "./incodeText";
import { registerHarness, type HarnessAdapter } from "../../core/registry";

export const incodeAdapter: HarnessAdapter = {
  id: "incode",
  live: true,
  // incode refuses a second session/prompt while one is running.
  canSteer: false,
  sendTurn: sendIncodeTurn,
  steerTurn: steerIncodeTurn,
  cancelTurn: cancelIncodeTurn,
  respondApproval: respondIncodeApproval,
  stopSession: stopIncodeSession,
  forgetSession: forgetIncodeSession,
  bindSession: bindIncodeSession,
  refreshCatalog: refreshIncodeCatalog,
  // One read-only `incode --acp` child per prompt (incodeText.ts).
  runTextPrompt: runIncodeTextPrompt,
  stopTextPrompt: stopIncodeTextPrompt,
};

let registered = false;

export function ensureIncodeRegistered(): void {
  if (registered) return;
  registerHarness(incodeAdapter);
  registered = true;
}
