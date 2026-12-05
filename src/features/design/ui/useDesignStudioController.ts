// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { PageShownContext } from "../../../app/shell/KeptOpen";
import { DESIGN_WINDOW_SCOPE } from "../../chat/model/chatScope";
import type { ChatPageBridge } from "../../chat/ui/chatPageSlots";
import {
  buildStudioParamsPayload,
  defaultStudioParams,
  formatStudioAgentContext,
  getSubTypeDef,
} from "../model/designCatalog";
import {
  defaultStudioModelForSubType,
  loadDesignModelsConfig,
} from "../model/designModelsStore";
import type {
  DesignSubTypeId,
  StudioAsset,
  StudioErrorGuidance,
  StudioModelInfo,
  StudioParamsState,
  StudioReferenceItem,
} from "../model/designTypes";
import {
  deleteStudioHistoryItem,
  describeStudioError,
  fetchMergedStudioHistory,
  fetchStudioModels,
  loadLocalStudioHistory,
  loadThreadSubTypes,
  planStudioPrompt,
  pollStudioJob,
  recordThreadSubType,
  saveLocalStudioAssets,
  submitStudioGenerate,
} from "../model/studioApi";
import type { ActiveStudioRun } from "./DesignStage";

interface ExecuteGenerationArgs {
  subType: DesignSubTypeId;
  params: StudioParamsState;
  references: readonly StudioReferenceItem[];
  promptText: string;
  cwd: string;
  chatId: string | null;
  signal: AbortSignal;
  onRunUpdate: (run: ActiveStudioRun) => void;
}

async function executeStudioGeneration({
  subType,
  params,
  references,
  promptText,
  cwd,
  chatId,
  signal,
  onRunUpdate,
}: ExecuteGenerationArgs): Promise<StudioAsset[] | null> {
  const def = getSubTypeDef(subType);
  const label = promptText || def.label;
  const initial = await submitStudioGenerate(
    {
      category: def.category,
      subType,
      provider: params.provider,
      model: params.model,
      prompt: promptText,
      negativePrompt: params.negativePrompt,
      params: buildStudioParamsPayload(subType, params),
      references: [...references],
      workspace: cwd,
      chatId,
    },
    signal,
  );
  onRunUpdate({ jobId: initial.jobId, prompt: label, status: initial.status, progress: initial.progress });
  const beforeUrl = references.find((r) => r.slot === "source_image" || r.slot === "first_frame")?.dataUrl;
  const done =
    initial.status === "succeeded"
      ? initial
      : await pollStudioJob(initial.jobId, {
          subType,
          beforeUrl,
          signal,
          onUpdate: (j) => onRunUpdate({ jobId: j.jobId, prompt: label, status: j.status, progress: j.progress }),
        });
  return done.outputs?.length ? done.outputs : null;
}

interface AssetCallbacksArgs {
  draft: string;
  selectedAssetId: string | null;
  bridgeRef: RefObject<ChatPageBridge | null>;
  setSubType: (id: DesignSubTypeId) => void;
  setSelectedAssetId: (id: string | null) => void;
  setRefsBySubType: Dispatch<SetStateAction<Partial<Record<DesignSubTypeId, StudioReferenceItem[]>>>>;
  setDraft: (text: string) => void;
  setAssets: (items: StudioAsset[]) => void;
}

function useStudioAssetCallbacks({
  draft,
  selectedAssetId,
  bridgeRef,
  setSubType,
  setSelectedAssetId,
  setRefsBySubType,
  setDraft,
  setAssets,
}: AssetCallbacksArgs) {
  const onSelectSidebarAsset = useCallback(
    (asset: StudioAsset) => {
      setSubType(asset.subType);
      setSelectedAssetId(asset.id);
      if (asset.chatId) bridgeRef.current?.openChat(asset.chatId);
    },
    [bridgeRef, setSelectedAssetId, setSubType],
  );

  const onDeleteAsset = useCallback(
    (assetId: string) => {
      void deleteStudioHistoryItem(assetId).then(setAssets);
      if (selectedAssetId === assetId) setSelectedAssetId(null);
    },
    [selectedAssetId, setAssets, setSelectedAssetId],
  );

  const onUseAsFirstFrame = useCallback(
    (url: string, promptText: string) => {
      setSubType("cinematic");
      setRefsBySubType((prev) => ({
        ...prev,
        cinematic: [{ slot: "first_frame", label: "First Frame", dataUrl: url, name: "Keyframe" }],
      }));
      if (promptText && !draft.trim()) {
        bridgeRef.current?.replaceDraft(promptText);
        setDraft(promptText);
      }
    },
    [bridgeRef, draft, setDraft, setRefsBySubType, setSubType],
  );

  const onEditImage = useCallback(
    (url: string, promptText: string) => {
      setSubType("edit-image");
      setRefsBySubType((prev) => ({
        ...prev,
        "edit-image": [{ slot: "source_image", label: "Source Image", dataUrl: url, name: "Source" }],
      }));
      if (promptText && !draft.trim()) {
        bridgeRef.current?.replaceDraft(promptText);
        setDraft(promptText);
      }
    },
    [bridgeRef, draft, setDraft, setRefsBySubType, setSubType],
  );

  const onAskAgent = useCallback(
    (asset: StudioAsset) => {
      const seed = `Refine this ${asset.subType} creation ("${asset.prompt}", ${asset.url}): `;
      setDraft(seed);
      bridgeRef.current?.insertIntoChat(seed, "plain");
    },
    [bridgeRef, setDraft],
  );

  return { onSelectSidebarAsset, onDeleteAsset, onUseAsFirstFrame, onEditImage, onAskAgent };
}

interface StudioRunActionsArgs {
  cwd: string;
  subType: DesignSubTypeId;
  params: StudioParamsState;
  references: readonly StudioReferenceItem[];
  draft: string;
  bridgeRef: RefObject<ChatPageBridge | null>;
  updateParams: (patch: Partial<StudioParamsState>) => void;
  setDraft: (text: string) => void;
  setThreadSubTypes: (next: Record<string, DesignSubTypeId>) => void;
  setAssets: (items: StudioAsset[]) => void;
  setSelectedAssetId: (id: string | null) => void;
  setGuidance: (g: StudioErrorGuidance | null) => void;
}

function useStudioRunActions(args: StudioRunActionsArgs) {
  const { cwd, subType, params, references, draft, bridgeRef, updateParams, setDraft, setThreadSubTypes, setAssets, setSelectedAssetId, setGuidance } = args;
  const runAbortRef = useRef<AbortController | null>(null);
  const [activeRun, setActiveRun] = useState<ActiveStudioRun | null>(null);
  const [planning, setPlanning] = useState(false);
  const def = getSubTypeDef(subType);

  useEffect(() => () => runAbortRef.current?.abort(), []);

  const cancelRun = useCallback(() => {
    runAbortRef.current?.abort();
    setActiveRun(null);
  }, []);

  const handleAutoDirect = async () => {
    if (!draft.trim() && !params.productUrl.trim()) {
      setGuidance({
        title: "Add a brief or product URL first",
        message: "Type a few words in the composer (or paste a product URL in Marketing Ad) before clicking Auto-Direct.",
        needsProviderKey: false,
        retryable: true,
      });
      return;
    }
    setPlanning(true);
    setGuidance(null);
    try {
      const planned = await planStudioPrompt({
        category: def.category,
        subType,
        prompt: draft.trim(),
        params: buildStudioParamsPayload(subType, params),
      });
      if (planned.negativePrompt) updateParams({ negativePrompt: planned.negativePrompt });
      bridgeRef.current?.replaceDraft(planned.prompt);
      setDraft(planned.prompt);
    } catch (err) {
      setGuidance(describeStudioError(err));
    } finally {
      setPlanning(false);
    }
  };

  const handleGenerate = async () => {
    const promptText = draft.trim();
    if (!promptText && references.length === 0 && !params.productUrl.trim()) return;
    runAbortRef.current?.abort();
    const ctl = new AbortController();
    runAbortRef.current = ctl;

    const chatId = bridgeRef.current?.ensureChat(promptText.slice(0, 48) || def.label) ?? null;
    if (chatId) setThreadSubTypes(recordThreadSubType(chatId, subType));
    setGuidance(null);
    setActiveRun({ prompt: promptText || def.label, status: "queued" });

    try {
      const outputs = await executeStudioGeneration({
        subType,
        params,
        references,
        promptText,
        cwd,
        chatId,
        signal: ctl.signal,
        onRunUpdate: setActiveRun,
      });
      if (outputs) {
        setAssets(saveLocalStudioAssets(outputs));
        setSelectedAssetId(outputs[0]!.id);
      }
      setActiveRun(null);
    } catch (err) {
      setActiveRun(null);
      if (!ctl.signal.aborted) setGuidance(describeStudioError(err));
    }
  };

  return { activeRun, planning, cancelRun, handleAutoDirect, handleGenerate };
}

function useStudioCatalogSync() {
  const [models, setModels] = useState<StudioModelInfo[]>([]);
  const [assets, setAssets] = useState<StudioAsset[]>(() => loadLocalStudioHistory());
  const [guidance, setGuidance] = useState<StudioErrorGuidance | null>(null);
  const pageShown = useContext(PageShownContext);

  useEffect(() => {
    if (!pageShown) return;
    const ctl = new AbortController();
    void fetchStudioModels(ctl.signal).then((res) => {
      if (ctl.signal.aborted) return;
      if (res.models.length) setModels(res.models);
      setGuidance(res.guidance ?? null);
    });
    void fetchMergedStudioHistory(ctl.signal).then((res) => {
      if (!ctl.signal.aborted) setAssets(res.items);
    });
    return () => ctl.abort();
  }, [pageShown]);

  const refreshHistory = useCallback(() => {
    void fetchMergedStudioHistory().then((res) => setAssets(res.items));
  }, []);

  return { models, assets, setAssets, guidance, setGuidance, refreshHistory };
}

export function useDesignStudioController(cwd: string, bridgeRef: RefObject<ChatPageBridge | null>) {
  const [subType, setSubType] = useState<DesignSubTypeId>("create-image");
  const [paramsBySubType, setParamsBySubType] = useState<Partial<Record<DesignSubTypeId, StudioParamsState>>>({});
  const [refsBySubType, setRefsBySubType] = useState<Partial<Record<DesignSubTypeId, StudioReferenceItem[]>>>({});
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [threadSubTypes, setThreadSubTypes] = useState<Record<string, DesignSubTypeId>>(() => loadThreadSubTypes());
  const [draft, setDraft] = useState("");
  const { models, assets, setAssets, guidance, setGuidance, refreshHistory } = useStudioCatalogSync();

  const params = useMemo(() => {
    const existing = paramsBySubType[subType];
    if (existing) return existing;
    const base = defaultStudioParams(subType);
    const configuredModel = defaultStudioModelForSubType(loadDesignModelsConfig(), subType);
    return configuredModel && configuredModel !== "auto" ? { ...base, model: configuredModel } : base;
  }, [paramsBySubType, subType]);
  const references = refsBySubType[subType] ?? [];
  const def = getSubTypeDef(subType);

  const updateParams = useCallback(
    (patch: Partial<StudioParamsState>) =>
      setParamsBySubType((prev) => ({
        ...prev,
        [subType]: {
          ...(prev[subType] ?? {
            ...defaultStudioParams(subType),
            model: defaultStudioModelForSubType(loadDesignModelsConfig(), subType),
          }),
          ...patch,
        },
      })),
    [subType],
  );
  const updateReferences = useCallback(
    (next: StudioReferenceItem[]) => setRefsBySubType((prev) => ({ ...prev, [subType]: next })),
    [subType],
  );
  const handleActiveChatChange = useCallback(
    (chatId: string | null) => {
      if (chatId) setThreadSubTypes((prev) => (prev[chatId] ? prev : recordThreadSubType(chatId, subType)));
    },
    [subType],
  );
  const handleSelectSubType = useCallback((next: DesignSubTypeId) => {
    setSubType(next);
    setSelectedAssetId(null);
  }, []);

  const runActions = useStudioRunActions({
    cwd, subType, params, references, draft, bridgeRef,
    updateParams, setDraft, setThreadSubTypes, setAssets, setSelectedAssetId, setGuidance,
  });
  const assetCallbacks = useStudioAssetCallbacks({
    draft, selectedAssetId, bridgeRef, setSubType, setSelectedAssetId, setRefsBySubType, setDraft, setAssets,
  });

  const scopeWithPlaceholder = useMemo(() => ({ ...DESIGN_WINDOW_SCOPE, placeholder: def.placeholder }), [def.placeholder]);
  const extraContext = useMemo(
    () => formatStudioAgentContext({ subType, params, references, assets: assets.filter((a) => a.subType === subType) }),
    [subType, params, references, assets],
  );
  const selectedAsset = useMemo(() => assets.find((a) => a.id === selectedAssetId) ?? null, [assets, selectedAssetId]);
  const canGenerate = Boolean(draft.trim() || references.length > 0 || params.productUrl.trim());

  return {
    subType, draft, params, references, models, assets, selectedAsset, selectedAssetId, threadSubTypes,
    guidance, canGenerate, scopeWithPlaceholder, extraContext,
    setDraft, setSelectedAssetId, setGuidance, updateParams, updateReferences,
    handleActiveChatChange, handleSelectSubType, refreshHistory,
    ...runActions, ...assetCallbacks,
  };
}
