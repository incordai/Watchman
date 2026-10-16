import { useMemo } from "react";
import { Renderer, createParser } from "@openuidev/react-lang";
import { AgentMarkdown } from "../../sessions/ui/AgentMarkdown";
import type { OpenFileFn } from "../../search/model/search";
import { hasInteractivePart, replySegments } from "../model/replySegments";
import type { AssistantTextRenderer } from "../../sessions/ui/assistantText";
import { chatLibrary } from "./interactiveLibrary";

/*
 * A chat reply with pieces in it: its prose as Markdown, each fenced program
 * drawn by `chatLibrary`. Reached from ChatPage.tsx and from coding sessions
 * (sessions/ui/SessionPane.tsx) through the transcript's `AssistantTextContext`
 * (sessions/ui/assistantText.tsx), only for a reply that has a piece in it —
 * every other reply stays plain `AgentMarkdown`.
 */

const parser = createParser(chatLibrary.toJSONSchema(), chatLibrary.root);

/**
 * The transcript renderer both the Chat page and coding sessions provide
 * (`AssistantTextContext`): a reply with a piece in it is drawn here, any
 * other stays Markdown.
 */
export const renderInteractiveReply: AssistantTextRenderer = (text, streaming, links) =>
  hasInteractivePart(text) ? (
    <InteractiveReply text={text} streaming={streaming} cwd={links.cwd} onOpenFile={links.onOpenFile} />
  ) : null;

export function InteractiveReply({
  text,
  streaming,
  cwd,
  onOpenFile,
}: {
  text: string;
  streaming: boolean;
  cwd?: string;
  onOpenFile?: OpenFileFn;
}) {
  const segments = useMemo(() => replySegments(text), [text]);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {segments.map((segment, i) =>
        segment.kind === "text" ? (
          <AgentMarkdown
            key={i}
            text={segment.text}
            streaming={streaming && i === segments.length - 1}
            cwd={cwd}
            onOpenFile={onOpenFile}
          />
        ) : (
          <UiPiece key={i} program={segment.program} streaming={streaming && segment.open} />
        ),
      )}
    </div>
  );
}

function UiPiece({ program, streaming }: { program: string; streaming: boolean }) {
  // A finished program that draws nothing is shown as the code the model
  // wrote, so a reply never silently loses part of itself.
  const drawable = useMemo(() => streaming || parser.parse(program).root !== null, [program, streaming]);
  if (!drawable) {
    return (
      <div className="min-w-0">
        <p className="mb-1 text-[11px] text-content/45">This part of the reply couldn't be drawn:</p>
        <AgentMarkdown text={`\`\`\`\n${program}\n\`\`\``} />
      </div>
    );
  }
  return <Renderer response={program} library={chatLibrary} isStreaming={streaming} />;
}
