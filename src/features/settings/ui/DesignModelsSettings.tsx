// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { Trash2 } from "../../../shared/ui/icons";
import {
  addCustomDesignModel,
  loadDesignModelsConfig,
  mergeDesignCatalogModels,
  removeCustomDesignModel,
  saveDesignModelsConfig,
  subscribeDesignModelsConfig,
  toggleDesignModelEnabled,
  type DesignModelsConfig,
} from "../../design/model/designModelsStore";
import type { StudioModelInfo } from "../../design/model/designTypes";
import { fetchStudioModels } from "../../design/model/studioApi";
import { getModelSnapshot, modelsFor, subscribeModels } from "../../sessions/model/models";
import { HARNESSES, HARNESS_TITLE } from "../../sessions/model/session";
import { Group, Row, Select, Toggle } from "./settingsControls";

function ModalityModelGroup({
  groupTitle,
  groupDesc,
  defaultRowId,
  defaultLabel,
  defaultDesc,
  listRowId,
  listLabel,
  listDesc,
  defaultValue,
  models,
  disabledIds,
  customIds,
  onDefaultChange,
}: {
  groupTitle: string;
  groupDesc: string;
  defaultRowId: string;
  defaultLabel: string;
  defaultDesc: string;
  listRowId: string;
  listLabel: string;
  listDesc: string;
  defaultValue: string;
  models: readonly StudioModelInfo[];
  disabledIds: ReadonlySet<string>;
  customIds: ReadonlySet<string>;
  onDefaultChange: (value: string) => void;
}) {
  const enabledOptions = [
    { value: "auto", label: "Auto (best available for sub-type)" },
    ...models
      .filter((m) => !disabledIds.has(m.id))
      .map((m) => ({ value: m.id, label: `${m.label} · ${m.providerLabel}` })),
  ];

  return (
    <Group title={groupTitle} description={groupDesc}>
      <Row id={defaultRowId} label={defaultLabel} description={defaultDesc}>
        <Select label={defaultLabel} value={defaultValue} options={enabledOptions} onChange={onDefaultChange} />
      </Row>
      <Row id={listRowId} label={listLabel} description={listDesc} />
      {models.map((m) => {
        const enabled = !disabledIds.has(m.id);
        const isCustom = customIds.has(m.id);
        return (
          <Row
            key={m.id}
            label={m.label}
            description={`${m.providerLabel} · ${m.id}`}
          >
            <div className="flex items-center gap-2">
              {isCustom ? (
                <button
                  type="button"
                  aria-label={`Remove ${m.label}`}
                  onClick={() => removeCustomDesignModel(m.id)}
                  className="grid size-6 place-items-center rounded-md text-content/45 hover:bg-content/8 hover:text-danger"
                >
                  <Trash2 className="size-3.5" />
                </button>
              ) : null}
              <Toggle
                label={`Enable ${m.label} in Design`}
                on={enabled}
                onChange={(on) => toggleDesignModelEnabled(m.id, on)}
              />
            </div>
          </Row>
        );
      })}
    </Group>
  );
}

function CustomDesignModelAdder() {
  const [provider, setProvider] = useState("fal");
  const [modality, setModality] = useState<"image" | "video" | "3d" | "audio">("image");
  const [modelId, setModelId] = useState("");
  const [label, setLabel] = useState("");

  const submit = () => {
    if (!modelId.trim()) return;
    addCustomDesignModel({ id: modelId, label, provider, modality });
    setModelId("");
    setLabel("");
  };

  return (
    <Group
      title="Custom Studio models"
      description="Add any fal.ai, Atlas Cloud, or Runware model ID so it appears in the Design Studio model dropdown."
    >
      <Row
        id="design-custom-model"
        label="Add custom studio model"
        description="Register a provider endpoint or model ID specifically for Image, Video, 3D, or Audio generation."
      >
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Select
            label="Custom studio provider"
            value={provider}
            options={[
              { value: "fal", label: "fal.ai" },
              { value: "atlas", label: "Atlas Cloud" },
              { value: "runware", label: "Runware" },
            ]}
            onChange={setProvider}
          />
          <Select
            label="Custom studio modality"
            value={modality}
            options={[
              { value: "image", label: "Image" },
              { value: "video", label: "Video" },
              { value: "3d", label: "3D Model" },
              { value: "audio", label: "Audio" },
            ]}
            onChange={(v) => setModality(v as "image" | "video" | "3d" | "audio")}
          />
          <input
            type="text"
            value={modelId}
            onChange={(e) => setModelId(e.target.value)}
            placeholder="Model ID (e.g. fal-ai/flux-pro)"
            aria-label="Custom studio model ID"
            className="h-7 w-44 rounded-md border border-content/10 bg-content/4 px-2 text-[12px] text-content placeholder:text-content/35 focus:border-content/25 focus:outline-none"
          />
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Display name"
            aria-label="Custom studio model display name"
            className="h-7 w-36 rounded-md border border-content/10 bg-content/4 px-2 text-[12px] text-content placeholder:text-content/35 focus:border-content/25 focus:outline-none"
          />
          <SecondaryButton onClick={submit} disabled={!modelId.trim()}>
            Add model
          </SecondaryButton>
        </div>
      </Row>
    </Group>
  );
}

function DesignAssistantModelCard({ config }: { config: DesignModelsConfig }) {
  const modelsVersion = useSyncExternalStore(subscribeModels, getModelSnapshot);
  const options = useMemo(() => {
    const allAgentModels = HARNESSES.flatMap((h) => modelsFor(h));
    return [
      { value: "auto", label: "Automatic (follow active Chat model)" },
      ...allAgentModels.slice(0, 60).map((m) => ({
        value: m.id,
        label: `${m.name} · ${HARNESS_TITLE[m.harness] ?? m.harness}`,
      })),
    ];
  }, [modelsVersion]);

  return (
    <Group
      title="Design chat & prompt director"
      description="Coding models cannot render images or video directly; this separate LLM plans shots, rewrites prompts for Auto-Direct, and drives Studio MCP tools."
    >
      <Row
        id="design-assistant-model"
        label="Design chat & prompt director"
        description="Which language model handles Design Studio conversations and Auto-Direct prompt enhancement, independent from coding sessions."
      >
        <Select
          label="Design chat & prompt director"
          value={config.assistantModel}
          options={options}
          onChange={(assistantModel) => saveDesignModelsConfig({ assistantModel })}
        />
      </Row>
    </Group>
  );
}

export function DesignModelsSettings() {
  const config = useSyncExternalStore(subscribeDesignModelsConfig, loadDesignModelsConfig);
  const [liveModels, setLiveModels] = useState<StudioModelInfo[]>([]);

  useEffect(() => {
    const ctl = new AbortController();
    void fetchStudioModels(ctl.signal)
      .then((res) => {
        if (res.models.length) setLiveModels(res.models);
      })
      .catch(() => {});
    return () => ctl.abort();
  }, []);

  const catalog = useMemo(() => mergeDesignCatalogModels(liveModels, config), [liveModels, config]);
  const disabledIds = useMemo(() => new Set(config.disabledModelIds), [config.disabledModelIds]);
  const customIds = useMemo(() => new Set(config.customModels.map((m) => m.id)), [config.customModels]);

  const imageModels = useMemo(() => catalog.filter((m) => m.categories.includes("image")), [catalog]);
  const videoModels = useMemo(() => catalog.filter((m) => m.categories.includes("video")), [catalog]);
  const meshModels = useMemo(
    () => catalog.filter((m) => m.subTypes?.includes("3d") || (!m.subTypes?.length && m.categories.includes("other"))),
    [catalog],
  );
  const audioModels = useMemo(() => catalog.filter((m) => m.subTypes?.includes("audio")), [catalog]);

  return (
    <div className="space-y-6">
      <DesignAssistantModelCard config={config} />

      <ModalityModelGroup
        groupTitle="Image models"
        groupDesc="Dedicated image, mascot, character, and inpaint models shown in the Design Studio Image tab."
        defaultRowId="design-image-default"
        defaultLabel="Default image model"
        defaultDesc="Model selected initially when creating images, mascots, characters, or edits."
        listRowId="design-image-models"
        listLabel="Enabled image models"
        listDesc="Turn individual image generators on or off in the Design Studio model picker."
        defaultValue={config.defaultImageModel}
        models={imageModels}
        disabledIds={disabledIds}
        customIds={customIds}
        onDefaultChange={(defaultImageModel) => saveDesignModelsConfig({ defaultImageModel })}
      />

      <ModalityModelGroup
        groupTitle="Video models"
        groupDesc="Dedicated text-to-video and keyframe-to-video models shown in the Design Studio Video tab."
        defaultRowId="design-video-default"
        defaultLabel="Default video model"
        defaultDesc="Model selected initially for Cinematic shots, Marketing Ads, and Viral Shorts."
        listRowId="design-video-models"
        listLabel="Enabled video models"
        listDesc="Turn individual video generators on or off in the Design Studio model picker."
        defaultValue={config.defaultVideoModel}
        models={videoModels}
        disabledIds={disabledIds}
        customIds={customIds}
        onDefaultChange={(defaultVideoModel) => saveDesignModelsConfig({ defaultVideoModel })}
      />

      <Group
        title="3D & Audio models"
        description="Dedicated mesh and audio synthesis models shown in the Design Studio Other tab."
      >
        <Row
          id="design-3d-default"
          label="Default 3D model"
          description="Model selected initially when generating textured 3D .glb assets."
        >
          <Select
            label="Default 3D model"
            value={config.default3dModel}
            options={[
              { value: "auto", label: "Auto (best available 3D generator)" },
              ...meshModels
                .filter((m) => !disabledIds.has(m.id))
                .map((m) => ({ value: m.id, label: `${m.label} · ${m.providerLabel}` })),
            ]}
            onChange={(default3dModel) => saveDesignModelsConfig({ default3dModel })}
          />
        </Row>
        <Row
          id="design-audio-default"
          label="Default audio model"
          description="Model selected initially when generating songs, voiceovers, or voice clones."
        >
          <Select
            label="Default audio model"
            value={config.defaultAudioModel}
            options={[
              { value: "auto", label: "Auto (best available audio generator)" },
              ...audioModels
                .filter((m) => !disabledIds.has(m.id))
                .map((m) => ({ value: m.id, label: `${m.label} · ${m.providerLabel}` })),
            ]}
            onChange={(defaultAudioModel) => saveDesignModelsConfig({ defaultAudioModel })}
          />
        </Row>
        <Row
          id="design-other-models"
          label="Enabled 3D & audio models"
          description="Turn individual 3D mesh and audio generators on or off in the Design Studio model picker."
        />
        {[...meshModels, ...audioModels].map((m) => (
          <Row key={m.id} label={m.label} description={`${m.providerLabel} · ${m.id}`}>
            <div className="flex items-center gap-2">
              {customIds.has(m.id) ? (
                <button
                  type="button"
                  aria-label={`Remove ${m.label}`}
                  onClick={() => removeCustomDesignModel(m.id)}
                  className="grid size-6 place-items-center rounded-md text-content/45 hover:bg-content/8 hover:text-danger"
                >
                  <Trash2 className="size-3.5" />
                </button>
              ) : null}
              <Toggle
                label={`Enable ${m.label} in Design`}
                on={!disabledIds.has(m.id)}
                onChange={(on) => toggleDesignModelEnabled(m.id, on)}
              />
            </div>
          </Row>
        ))}
      </Group>

      <CustomDesignModelAdder />
    </div>
  );
}
