import type { AgentModel } from "../../../../features/sessions/model/models";

/** Oh My Pi's one listed model: whichever the CLI is set to. Assembled by `core/seedModels.ts`. */
export const OMP_SEED_MODELS: AgentModel[] = [
  {
    id: "omp:default",
    harness: "omp",
    name: "Default",
    nativeId: "",
  },
];
