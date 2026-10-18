import { createContext } from "react";

/**
 * Whether the transcript around a reply is on screen. Provided by
 * AgentTranscript.tsx (its `visible` prop) and read by AgentMarkdown.tsx, so a
 * reply's reveal clock stops while a pooled or background tab stays mounted.
 */
export const TranscriptVisibility = createContext(true);
