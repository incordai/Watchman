import type { AgentModel } from "../../../../features/sessions/model/models";

/** Pi's one listed model: whichever the CLI is set to. Assembled by `core/seedModels.ts`. */
export const PI_SEED_MODELS: AgentModel[] = [
  {
    id: "pi:default",
    harness: "pi",
    name: "Default",
    nativeId: "",
  },
];
