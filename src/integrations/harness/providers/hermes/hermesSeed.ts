import type { AgentModel } from "../../../../features/sessions/model/models";

/** Hermes' one listed model: the one its own configuration names. Assembled by `core/seedModels.ts`. */
export const HERMES_SEED_MODELS: AgentModel[] = [
  {
    id: "hermes:default",
    harness: "hermes",
    name: "Configured model",
    nativeId: "",
  },
];
