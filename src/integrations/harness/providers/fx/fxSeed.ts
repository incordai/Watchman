import type { AgentModel } from "../../../../features/sessions/model/models";

/** The FX models Watchman lists before the CLI has answered with its own list. Assembled by `core/seedModels.ts`. */
export const FX_SEED_MODELS: AgentModel[] = [
  {
    id: "fx:zai/glm-5.2-fast",
    harness: "fx",
    name: "GLM 5.2 Fast",
    nativeId: "zai/glm-5.2-fast",
  },
];
