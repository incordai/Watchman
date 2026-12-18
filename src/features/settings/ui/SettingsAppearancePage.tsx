// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { ImagePlus, Loader } from "../../../shared/ui/icons";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { useReportInlineError } from "../../notifications/model/networkStatus";
import {
  AccentColorPicker,
  Group,
  Row,
  Segmented,
  Select,
  SettingsTabs,
  Slider,
  Toggle,
} from "./settingsControls";
import { GradientBlurBackground } from "./GradientBlurBackground";
import { useColorScheme } from "../../../shared/hooks/useColorScheme";
import {
  CHAT_BACKGROUND_OPACITY_MAX,
  CHAT_BACKGROUND_OPACITY_MIN,
  chatBackgroundSrc,
  loadBackgroundDots,
  NEW_THREAD_BACKGROUND_EFFECT_DESCRIPTIONS,
  NEW_THREAD_BACKGROUND_EFFECT_LABELS,
  NEW_THREAD_BACKGROUND_EFFECTS,
  saveBackgroundDots,
  SIDEBAR_BLUR_MAX,
  SIDEBAR_BLUR_MIN,
  SIDEBAR_OPACITY_MAX,
  SIDEBAR_OPACITY_MIN,
  subscribeBackgroundDots,
  THEME_DARK_LIGHTNESS_MAX,
  THEME_DARK_LIGHTNESS_MIN,
  THEME_HUE_MAX,
  THEME_HUE_MIN,
  THEME_SATURATION_MAX,
  THEME_SATURATION_MIN,
} from "../model/appearance";
import { UI_SCALE_PERCENTS } from "../model/uiScale";
import { PetPicker } from "./PetPicker";
import type { AppearanceSettings } from "./useAppearanceSettings";

function AppearanceThemeGroup({ appearance }: { appearance: AppearanceSettings }) {
  const backgroundDots = useSyncExternalStore(subscribeBackgroundDots, loadBackgroundDots);
  return (
    <Group
      title="Theme"
      description="Dark and light share the same tint, so the color settings below apply to both."
    >
      <Row id="theme" label="Theme" description="System follows the OS appearance.">
        <Segmented
          label="Theme"
          value={appearance.themePreference}
          options={[
            { value: "system", label: "System" },
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
          ]}
          onChange={appearance.onThemePreference}
        />
      </Row>
      <Row
        id="accent-color"
        label="Accent color"
        description="Used for the composer send button and your message bubbles."
      >
        <AccentColorPicker value={appearance.accentColor} onChange={appearance.onAccentColor} />
      </Row>
      <Row
        id="pet"
        label="Pet"
        description="Runs along the chat box while an agent works, keeps you company on breaks and helps with the code puzzle. More pets are on the way."
      >
        <PetPicker />
      </Row>
      <Row
        id="background-dots"
        label="Background dots"
        description="A faint grid of dots over the window in the accent color. Moving dots spring away from the pointer."
      >
        <Segmented
          label="Background dots"
          value={backgroundDots}
          options={[
            { value: "off", label: "Off" },
            { value: "still", label: "Still" },
            { value: "moving", label: "Moving" },
          ]}
          onChange={saveBackgroundDots}
        />
      </Row>
    </Group>
  );
}

function AppearanceColorGroup({ appearance }: { appearance: AppearanceSettings }) {
  const lightTheme = useColorScheme() === "light";
  return (
    <Group
      title="Color"
      description="Hue and saturation tint every surface. Lightness only moves the dark theme."
    >
      <Row id="hue" label="Hue" description="Base hue for accents and tinted surfaces.">
        <Slider
          label="Hue"
          value={appearance.themeHue}
          display={`${appearance.themeHue}°`}
          min={THEME_HUE_MIN}
          max={THEME_HUE_MAX}
          onChange={(value) => appearance.onTint(value, appearance.themeSaturation)}
        />
      </Row>
      <Row
        id="saturation"
        label="Saturation"
        description="How strongly the hue tints the interface. Zero keeps it neutral."
      >
        <Slider
          label="Saturation"
          value={appearance.themeSaturation}
          display={`${appearance.themeSaturation}%`}
          min={THEME_SATURATION_MIN}
          max={THEME_SATURATION_MAX}
          onChange={(value) => appearance.onTint(appearance.themeHue, value)}
        />
      </Row>
      <Row
        id="dark-lightness"
        label="Dark-mode lightness"
        description={
          lightTheme
            ? "This only affects dark mode. Your dark-mode value is preserved."
            : "Base brightness of the dark theme. Lower values are darker; zero is true black."
        }
      >
        <Slider
          label="Dark-mode lightness"
          value={appearance.themeDarkLightness}
          display={`${appearance.themeDarkLightness}%`}
          min={THEME_DARK_LIGHTNESS_MIN}
          max={THEME_DARK_LIGHTNESS_MAX}
          onChange={appearance.onDarkLightness}
          disabled={lightTheme}
        />
      </Row>
    </Group>
  );
}

function AppearanceTranslucencyGroup({ appearance }: { appearance: AppearanceSettings }) {
  const percent = Math.round(appearance.opacity * 100);
  return (
    <Group
      id="translucency"
      title="Translucency"
      description="How much of the desktop shows through Watchman, in both themes. Blur costs more to composite the higher it goes."
    >
      <Row
        id="sidebar-opacity"
        label="Sidebar opacity"
        description="Applies to the project rail and the other glass panes."
      >
        <Slider
          label="Sidebar opacity"
          value={percent}
          display={`${percent}%`}
          min={Math.round(SIDEBAR_OPACITY_MIN * 100)}
          max={Math.round(SIDEBAR_OPACITY_MAX * 100)}
          onChange={appearance.onOpacity}
        />
      </Row>
      <Row id="blur" label="Blur radius" description="Background blur behind the window.">
        <Slider
          label="Blur radius"
          value={appearance.blur}
          display={String(appearance.blur)}
          min={SIDEBAR_BLUR_MIN}
          max={SIDEBAR_BLUR_MAX}
          onChange={appearance.onBlur}
        />
      </Row>
      <Row
        id="main-pane-glass"
        label="Window transparency"
        description="Apply translucent liquid-glass transparency across the entire app, including the sidebar and main pane."
      >
        <Toggle
          label="Window transparency"
          on={appearance.bodyGlass}
          onChange={appearance.onBodyGlass}
        />
      </Row>
    </Group>
  );
}

function AppearanceLayoutGroup({ appearance }: { appearance: AppearanceSettings }) {
  return (
    <Group title="Layout">
      <Row
        id="collapsed-project-rail"
        label="Collapsed project rail"
        description="Keep project navigation available as a compact icon rail, or hide the rail completely."
      >
        <Segmented
          label="Collapsed project rail"
          value={appearance.collapsedProjectRailMode}
          options={[
            { value: "compact", label: "Icon rail" },
            { value: "hidden", label: "Hidden" },
          ]}
          onChange={appearance.onCollapsedProjectRailMode}
        />
      </Row>
      <Row
        id="interface-scale"
        label="Interface scale"
        description="Zoom the whole interface. You can also use Ctrl+=, Ctrl+-, and Ctrl+0 (Cmd on macOS)."
      >
        <Select
          label="Interface scale"
          value={String(Math.round(appearance.uiScale * 100))}
          options={UI_SCALE_PERCENTS.map((percent) => ({
            value: String(percent),
            label: `${percent}%`,
          }))}
          onChange={(value) => appearance.onUiScale(Number(value))}
        />
      </Row>
      <Row
        id="show-excluded-files"
        label="Show excluded files"
        description="Show files and folders Git excludes, such as build output and dependencies, in the explorer."
      >
        <Toggle
          label="Show excluded files"
          on={appearance.showExcludedFiles}
          onChange={appearance.onShowExcludedFiles}
        />
      </Row>
    </Group>
  );
}

function ChatBackgroundPreviewHeader({
  appearance,
  hasImage,
  emptyVisibility,
}: {
  appearance: AppearanceSettings;
  hasImage: boolean;
  emptyVisibility: number;
}) {
  const busy = appearance.chatBackgroundBusy;
  useReportInlineError("settings:chat-background", "Chat background issue", appearance.chatBackgroundError);
  return (
    <div className="border-b border-content/5 p-4 last:border-b-0">
      <div className="overflow-hidden rounded-lg border border-content/10">
        {hasImage ? (
          <div
            className={`relative h-36 ${appearance.newThreadBackgroundEffect === "gradient-blur" ? "bg-background-base" : ""}`}
          >
            {appearance.newThreadBackgroundEffect === "gradient-blur" ? (
              <GradientBlurBackground
                className="gradient-blur-preview absolute inset-0"
                style={{ opacity: appearance.chatBackgroundEmptyOpacity }}
              />
            ) : (
              <div
                aria-hidden
                className="chat-background-fade size-full bg-cover bg-center bg-no-repeat"
                style={{
                  backgroundImage: "var(--chat-background-image)",
                  opacity: appearance.chatBackgroundEmptyOpacity,
                }}
              />
            )}
            <span className="pointer-events-none absolute bottom-2 left-2 text-[11px] text-content/40">
              Empty chat preview at {emptyVisibility}%
            </span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void appearance.onChooseChatBackground()}
            disabled={busy}
            className="flex h-36 w-full flex-col items-center justify-center gap-2 text-content/40 hover:bg-content/5 hover:text-content/70 disabled:cursor-default disabled:opacity-40"
          >
            {busy ? (
              <Loader className="size-5 animate-spin" aria-hidden />
            ) : (
              <ImagePlus className="size-5" aria-hidden />
            )}
            <span className="text-[12px]">Choose an image</span>
          </button>
        )}
      </div>
      {hasImage ? (
        <div className="mt-3 flex items-center justify-end gap-2">
          <SecondaryButton onClick={() => void appearance.onChooseChatBackground()} disabled={busy}>
            {busy ? <Loader className="size-3.5 animate-spin" aria-hidden /> : null}
            Change
          </SecondaryButton>
          <SecondaryButton
            onClick={() => void appearance.onClearChatBackground()}
            disabled={busy}
            danger
          >
            Remove
          </SecondaryButton>
        </div>
      ) : null}
    </div>
  );
}

function ChatBackgroundCard({ appearance }: { appearance: AppearanceSettings }) {
  const src = chatBackgroundSrc(appearance.chatBackgroundPath);
  const hasImage = Boolean(appearance.chatBackgroundPath && src);
  const emptyVisibility = Math.round(appearance.chatBackgroundEmptyOpacity * 100);
  const sessionVisibility = Math.round(appearance.chatBackgroundSessionOpacity * 100);

  return (
    <Group
      id="chat-background"
      title="Chat background"
      description="An image behind your chat panes. It stays on this device."
    >
      <ChatBackgroundPreviewHeader
        appearance={appearance}
        hasImage={hasImage}
        emptyVisibility={emptyVisibility}
      />
      {hasImage ? (
        <>
          <Row
            label="Background effect"
            description={
              NEW_THREAD_BACKGROUND_EFFECT_DESCRIPTIONS[appearance.newThreadBackgroundEffect]
            }
          >
            <Segmented
              label="Background effect"
              value={appearance.newThreadBackgroundEffect}
              options={NEW_THREAD_BACKGROUND_EFFECTS.map((effect) => ({
                value: effect,
                label: NEW_THREAD_BACKGROUND_EFFECT_LABELS[effect],
              }))}
              onChange={appearance.onNewThreadBackgroundEffect}
              optionIdPrefix="new-thread-background-effect"
            />
          </Row>
          <Row label="Show on" description="Empty sessions only, or every conversation.">
            <Segmented
              label="Show background on"
              value={appearance.chatBackgroundScope}
              options={[
                { value: "empty", label: "Empty only" },
                { value: "all", label: "All sessions" },
              ]}
              onChange={appearance.onChatBackgroundScope}
            />
          </Row>
          <Row
            label="Empty chat visibility"
            description="Background strength before a chat has messages."
          >
            <Slider
              label="Empty chat background visibility"
              value={emptyVisibility}
              display={`${emptyVisibility}%`}
              min={Math.round(CHAT_BACKGROUND_OPACITY_MIN * 100)}
              max={Math.round(CHAT_BACKGROUND_OPACITY_MAX * 100)}
              onChange={appearance.onChatBackgroundEmptyOpacity}
            />
          </Row>
          <Row
            label="Session visibility"
            description="Background strength once the conversation has messages."
          >
            <Slider
              label="Session background visibility"
              value={sessionVisibility}
              display={`${sessionVisibility}%`}
              min={Math.round(CHAT_BACKGROUND_OPACITY_MIN * 100)}
              max={Math.round(CHAT_BACKGROUND_OPACITY_MAX * 100)}
              onChange={appearance.onChatBackgroundSessionOpacity}
            />
          </Row>
        </>
      ) : null}
    </Group>
  );
}

export function AppearancePage({ appearance }: { appearance: AppearanceSettings }) {
  return (
    <SettingsTabs
      label="Appearance sections"
      tabs={[
        {
          id: "theme",
          label: "Theme",
          description:
            "Dark and light share the same tint, so the color settings below apply to both.",
          settingIds: ["theme", "accent-color", "pet", "background-dots"],
          content: <AppearanceThemeGroup appearance={appearance} />,
        },
        {
          id: "color",
          label: "Color",
          description:
            "Hue and saturation tint every surface. Lightness only moves the dark theme.",
          settingIds: ["hue", "saturation", "dark-lightness"],
          content: <AppearanceColorGroup appearance={appearance} />,
        },
        {
          id: "translucency",
          label: "Translucency",
          description:
            "How much of the desktop shows through Watchman, in both themes. Blur costs more to composite the higher it goes.",
          settingIds: ["translucency", "sidebar-opacity", "blur", "main-pane-glass"],
          content: <AppearanceTranslucencyGroup appearance={appearance} />,
        },
        {
          id: "background",
          label: "Background",
          description: "An image behind your chat panes. It stays on this device.",
          settingIds: ["chat-background"],
          content: <ChatBackgroundCard appearance={appearance} />,
        },
        {
          id: "layout",
          label: "Layout",
          settingIds: ["collapsed-project-rail", "interface-scale", "show-excluded-files"],
          content: <AppearanceLayoutGroup appearance={appearance} />,
        },
      ]}
    />
  );
}
