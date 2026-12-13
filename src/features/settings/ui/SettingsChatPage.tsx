// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import {
  DEFAULT_SESSION_CAPTURE,
  KEEP_DAY_CHOICES,
  loadSessionCaptureSettings,
  saveSessionCaptureSettings,
  type SessionCaptureSettings,
} from "../../sessions/data/sessionCaptureSettings";
import { BrowserSnapshotSettings, type BrowserCardProps } from "./BrowserSnapshotSettings";
import { Group, Row, Segmented, Select, SettingsTabs, Toggle } from "./settingsControls";
import {
  loadTranscriptAnchor,
  loadTranscriptLayout,
  saveTranscriptAnchor,
  saveTranscriptLayout,
  TRANSCRIPT_ANCHOR_CHANGE_EVENT,
  type TranscriptLayout,
} from "../model/appearance";
import type { RecentProject } from "../../projects/model/recents";
import {
  saveOpenLinksInWatchman,
  savePacedReveal,
  saveReadAttachmentsLocally,
  useOpenLinksInWatchman,
  usePacedReveal,
  useReadAttachmentsLocally,
} from "../model/displayPrefs";
import {
  loadChatAgentTools,
  loadComposerRunner,
  loadDiffViewer,
  loadFollowUpBehavior,
  loadFormatOnSave,
  loadGridArcadeEnabled,
  loadMinibarButton,
  loadMinibarPet,
  loadModelControls,
  saveChatAgentTools,
  saveComposerRunner,
  saveDiffViewer,
  saveFollowUpBehavior,
  saveFormatOnSave,
  saveGridArcadeEnabled,
  saveMinibarButton,
  saveMinibarPet,
  saveModelControls,
  type DiffViewer,
  type FollowUpBehavior,
  type ModelControls,
} from "../model/settings";

function ChatTranscriptGroup() {
  const pacedRevealOn = usePacedReveal();
  const readAttachmentsOn = useReadAttachmentsLocally();
  const openLinksInWatchman = useOpenLinksInWatchman();
  const [transcriptLayout, setTranscriptLayout] = useState<TranscriptLayout>(loadTranscriptLayout);
  const [transcriptAnchor, setTranscriptAnchor] = useState(loadTranscriptAnchor);

  useEffect(() => {
    const onAnchor = (event: Event) => {
      setTranscriptAnchor((event as CustomEvent<boolean>).detail === true);
    };
    window.addEventListener(TRANSCRIPT_ANCHOR_CHANGE_EVENT, onAnchor);
    return () => window.removeEventListener(TRANSCRIPT_ANCHOR_CHANGE_EVENT, onAnchor);
  }, []);

  return (
    <Group title="Transcript" description="How a conversation reads as it grows.">
      <Row
        id="transcript-layout"
        label="Transcript layout"
        description="Full width keeps user prompts as a spanning card. Chat aligns them to the right with a max width, like a messaging app."
      >
        <Segmented
          label="Transcript layout"
          value={transcriptLayout}
          options={[
            { value: "full", label: "Full width" },
            { value: "chat", label: "Chat" },
          ]}
          onChange={(next) => {
            saveTranscriptLayout(next);
            setTranscriptLayout(next);
          }}
        />
      </Row>
      <Row
        id="anchor-prompts"
        label="Anchor prompts to top"
        description="When you send, the new prompt sits at the top of the transcript and the reply grows into the space below. Turn this off to keep the classic layout, with the latest message resting on the composer."
      >
        <Toggle
          label="Anchor prompts to top"
          on={transcriptAnchor}
          onChange={(next) => {
            saveTranscriptAnchor(next);
            setTranscriptAnchor(next);
          }}
        />
      </Row>
      <Row
        id="paced-reveal"
        label="Smooth text reveal"
        description="Reveal incoming bursts gradually. Turn this off to show received text immediately. This changes presentation timing, not processing speed."
      >
        <Toggle label="Smooth text reveal" on={pacedRevealOn} onChange={savePacedReveal} />
      </Row>
      <Row
        id="read-attachments"
        label="Read attachments on this computer"
        description="Documents, images, video and audio you attach are read here first, and the AI gets their text instead of the file, which costs far fewer tokens. An image with no text in it still goes as a picture. Turn this off to send files as they are."
      >
        <Toggle
          label="Read attachments on this computer"
          on={readAttachmentsOn}
          onChange={saveReadAttachmentsLocally}
        />
      </Row>
      <Row
        id="open-links"
        label="Open links in"
        description="Where a web link you click in a chat, a session or the terminal opens. Sign-in pages and email links always use the system."
      >
        <Segmented
          label="Open links in"
          value={openLinksInWatchman ? "watchman" : "system"}
          options={[
            { value: "watchman", label: "Watchman Browser" },
            { value: "system", label: "System browser" },
          ]}
          onChange={(next) => saveOpenLinksInWatchman(next === "watchman")}
        />
      </Row>
    </Group>
  );
}

function ChatAgentToolsGroup() {
  const [chatAgentTools, setChatAgentTools] = useState(loadChatAgentTools);
  return (
    <Group title="Chat" description="What the Chat window's AI can use to answer.">
      <Row
        id="chat-agent-tools"
        label="Let the agent use its own tools"
        description="Claude, Codex and Antigravity search the web and read pages themselves to answer, as they do in sessions. Turn this off to have Watchman search on this computer and hand the agent what it found."
      >
        <Toggle
          label="Let the agent use its own tools"
          on={chatAgentTools}
          onChange={(next) => {
            saveChatAgentTools(next);
            setChatAgentTools(next);
          }}
        />
      </Row>
      <Row
        id="chat-incord-tools"
        label="Use Incord tools"
        description="Coming soon: the Incord agent's own tools, once it is ready. Until then this stays off and nothing changes."
      >
        <Toggle label="Use Incord tools" on={false} onChange={() => undefined} disabled />
      </Row>
    </Group>
  );
}

function ChatComposerGroup() {
  const [followUpBehavior, setFollowUpBehavior] = useState<FollowUpBehavior>(loadFollowUpBehavior);
  const [modelControls, setModelControls] = useState<ModelControls>(loadModelControls);
  return (
    <Group title="Composer" description="What the composer does with what you type.">
      <Row
        id="follow-up"
        label="Follow-up behavior"
        description="Smart Auto via Haru steers same-task corrections mid-turn and queues new tasks, or always Queue / Steer."
      >
        <Segmented
          label="Follow-up behavior"
          value={followUpBehavior}
          options={[
            { value: "auto", label: "Auto" },
            { value: "queue", label: "Queue" },
            { value: "steer", label: "Steer" },
          ]}
          onChange={(next) => {
            saveFollowUpBehavior(next);
            setFollowUpBehavior(next);
          }}
        />
      </Row>
      <Row
        id="model-controls"
        label="Model controls"
        description="Show model options beside the picker instead of inside the model menu."
      >
        <Segmented
          label="Model controls"
          value={modelControls}
          options={[
            { value: "menu", label: "Menu" },
            { value: "beside", label: "Beside" },
          ]}
          onChange={(next) => {
            saveModelControls(next);
            setModelControls(next);
          }}
        />
      </Row>
    </Group>
  );
}

function ChatEditorGroup() {
  const [formatOnSave, setFormatOnSave] = useState(loadFormatOnSave);
  const [diffViewer, setDiffViewer] = useState<DiffViewer>(loadDiffViewer);
  return (
    <Group title="Editor" description="What happens when you save a file in the workspace editor.">
      <Row
        id="format-on-save"
        label="Format on save"
        description="Run Prettier on supported files before writing. Off keeps the text you typed, including quote style."
      >
        <Toggle
          label="Format on save"
          on={formatOnSave}
          onChange={(next) => {
            saveFormatOnSave(next);
            setFormatOnSave(next);
          }}
        />
      </Row>
      <Row
        id="diff-view"
        label="Diff view"
        description="Editor keeps working-tree changes in the file. Unified stacks every changed file in one review, with sticky headers and collapsed unchanged lines."
      >
        <Segmented
          label="Diff view"
          value={diffViewer}
          options={[
            { value: "editor", label: "Editor" },
            { value: "unified", label: "Unified" },
          ]}
          onChange={(next) => {
            saveDiffViewer(next);
            setDiffViewer(next);
          }}
        />
      </Row>
    </Group>
  );
}

function ChatExtrasGroup() {
  const [composerRunner, setComposerRunner] = useState(loadComposerRunner);
  const [minibarPet, setMinibarPet] = useState(loadMinibarPet);
  const [barPetToggle, setBarPetToggle] = useState(() => loadMinibarButton("petToggle"));
  const [barGrip, setBarGrip] = useState(() => loadMinibarButton("grip"));
  const [gridArcadeEnabled, setGridArcadeEnabled] = useState(loadGridArcadeEnabled);

  return (
    <Group
      title="Extras"
      description="Idle animation, and nothing else. Turn both off for a still workspace."
    >
      <Row
        id="composer-mascot"
        label="Composer mascot"
        description="When a turn is running, the project mascot runs along the composer and sometimes grabs a coin. Press Space (or tap it on a phone) to play: jump the bugs for points while you wait."
      >
        <Toggle
          label="Composer mascot"
          on={composerRunner}
          onChange={(next) => {
            saveComposerRunner(next);
            setComposerRunner(next);
          }}
        />
      </Row>
      <Row
        id="minibar-pet"
        label="Pet on the minimized bar"
        description="Your pet on top of the bar Watchman minimizes to, acting out what your agents are doing: thinking, working, waiting for you."
      >
        <Toggle
          label="Pet on the minimized bar"
          on={minibarPet}
          onChange={(next) => {
            saveMinibarPet(next);
            setMinibarPet(next);
          }}
        />
      </Row>
      <Row
        id="minibar-pet-toggle"
        label="Pet show/hide button on the bar"
        description="A small button on the minimized bar that shows or hides the pet right there."
      >
        <Toggle
          label="Pet show/hide button on the bar"
          on={barPetToggle}
          onChange={(next) => {
            saveMinibarButton("petToggle", next);
            setBarPetToggle(next);
          }}
        />
      </Row>
      <Row
        id="minibar-grip"
        label="Drag handle on the bar"
        description="The handle on the minimized bar's left that moves it. Hidden, the bar stays where it is."
      >
        <Toggle
          label="Drag handle on the bar"
          on={barGrip}
          onChange={(next) => {
            saveMinibarButton("grip", next);
            setBarGrip(next);
          }}
        />
      </Row>
      <Row
        id="empty-session-games"
        label="Empty session games"
        description="Pac-man and snake idle on the empty-session grid. Hover the band to take a rest and play whichever is on screen; Escape takes you back to work. Turn this off to keep the pane still."
      >
        <Toggle
          label="Empty session games"
          on={gridArcadeEnabled}
          onChange={(next) => {
            saveGridArcadeEnabled(next);
            setGridArcadeEnabled(next);
          }}
        />
      </Row>
    </Group>
  );
}

function BrowserSnapshotCard(props: BrowserCardProps) {
  return <Group id="browser-auto-snapshot" {...props} />;
}

function SessionCaptureSetting() {
  const [settings, setSettings] = useState<SessionCaptureSettings>(DEFAULT_SESSION_CAPTURE);
  useEffect(() => {
    let current = true;
    void loadSessionCaptureSettings().then((loaded) => {
      if (current) setSettings(loaded);
    });
    return () => {
      current = false;
    };
  }, []);
  const change = (next: SessionCaptureSettings) => {
    setSettings(next);
    void saveSessionCaptureSettings(next).then(setSettings);
  };
  const choices = KEEP_DAY_CHOICES.includes(settings.keepDays)
    ? KEEP_DAY_CHOICES
    : [...KEEP_DAY_CHOICES, settings.keepDays].sort((a, b) => a - b);

  return (
    <Group
      id="session-capture"
      title="Session log"
      description="Watchman keeps everything an agent says and is told in a chat, and sends it to memory."
    >
      <Row
        id="session-capture-send"
        label="Send the full session log to memory"
        description="Each chat's log goes to the memory engine as it grows, whether or not a window is open. Turned off, nothing is sent and nothing is deleted from Watchman's log."
      >
        <Toggle
          label="Send the full session log to memory"
          on={settings.send}
          onChange={(send) => change({ ...settings, send })}
        />
      </Row>
      <Row
        id="session-capture-keep"
        label="Keep the log in Watchman for"
        description="Once memory holds a chat's log embedded and complete, Watchman deletes its own copy after the chat has been idle this long. Closing a chat removes it at once. The chat you read in Watchman is not touched."
      >
        <Select
          label="Keep the log in Watchman for"
          value={String(settings.keepDays)}
          options={choices.map((days) => ({
            value: String(days),
            label: days === 1 ? "1 day" : `${days} days`,
          }))}
          onChange={(value) => change({ ...settings, keepDays: Number(value) })}
        />
      </Row>
    </Group>
  );
}

export function ChatSection({ cwd, recents }: { cwd: string; recents?: RecentProject[] }) {
  return (
    <SettingsTabs
      label="Chat and Workspace sections"
      tabs={[
        {
          id: "transcript",
          label: "Transcript",
          description: "How a conversation reads as it grows.",
          settingIds: [
            "transcript-layout", "anchor-prompts", "paced-reveal",
            "read-attachments", "open-links",
          ],
          content: <ChatTranscriptGroup />,
        },
        {
          id: "chat",
          label: "Chat",
          description: "What the Chat window's AI can use to answer.",
          settingIds: ["chat-agent-tools", "chat-incord-tools"],
          content: <ChatAgentToolsGroup />,
        },
        {
          id: "composer",
          label: "Composer",
          description: "What the composer does with what you type.",
          settingIds: ["follow-up", "model-controls"],
          content: <ChatComposerGroup />,
        },
        {
          id: "editor",
          label: "Editor",
          description: "What happens when you save a file in the workspace editor.",
          settingIds: ["format-on-save", "diff-view"],
          content: <ChatEditorGroup />,
        },
        {
          id: "extras",
          label: "Extras",
          description: "Idle animation, and nothing else. Turn both off for a still workspace.",
          settingIds: [
            "composer-mascot", "minibar-pet", "minibar-pet-toggle",
            "minibar-grip", "empty-session-games",
          ],
          content: <ChatExtrasGroup />,
        },
        {
          id: "browser",
          label: "Browser",
          settingIds: ["browser-auto-snapshot"],
          content: (
            <BrowserSnapshotSettings cwd={cwd} recents={recents} card={BrowserSnapshotCard} />
          ),
        },
        {
          id: "session-log",
          label: "Logs",
          description:
            "Watchman keeps everything an agent says and is told in a chat, and sends it to memory.",
          settingIds: ["session-capture", "session-capture-send", "session-capture-keep"],
          content: <SessionCaptureSetting />,
        },
      ]}
    />
  );
}
