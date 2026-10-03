import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { LoaderCircle } from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Switch } from "../../memory/ui/Switch";
import {
  downloadVoiceModel,
  fetchVoiceStatus,
  removeVoiceModel,
  type VoiceStatus,
} from "../model/voiceEngine";
import {
  loadVoicePreferences,
  saveReadAloud,
  saveSpeechVoice,
  saveSpokenSend,
  saveVoiceLanguage,
  subscribeVoicePreferences,
  VOICE_LANGUAGES,
} from "../model/voicePreferences";
import { speak, speechAvailable, speechVoices } from "../model/speech";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { announceVoiceStatus } from "./useVoiceStatus";

const POLL_MS = 1_000;
const preferencesSnapshot = () => JSON.stringify(loadVoicePreferences());

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000).toLocaleString()} MB`;

/**
 * Settings › Voice: the speech-to-text model the Incord engine keeps for the
 * chat box's microphone — download it, see its state, remove it — and how
 * dictation behaves. The engine does the downloading and the listening.
 */
export function VoicePage() {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  /** The engine did not answer: there is no state to show until it does. */
  const [unreachable, setUnreachable] = useState(false);
  const [busy, setBusy] = useState(false);
  const prefs = JSON.parse(
    useSyncExternalStore(subscribeVoicePreferences, preferencesSnapshot, preferencesSnapshot),
  ) as ReturnType<typeof loadVoicePreferences>;
  const voices = useSpeechVoices();

  const load = () =>
    fetchVoiceStatus()
      .then((next) => {
        setStatus(next);
        setUnreachable(false);
        clearError("voice:engine");
      })
      .catch((reason: unknown) => {
        setUnreachable(true);
        reportError("voice:engine", "Couldn't reach the Incord engine", reasonText(reason));
      });

  useEffect(() => {
    void load();
  }, []);

  // While the engine downloads, follow its progress; stop once it settles.
  useEffect(() => {
    if (!status?.downloading) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [status?.downloading]);

  useEffect(() => {
    if (status && !status.downloading) announceVoiceStatus();
  }, [status?.installed, status?.downloading]);

  // A problem the engine reports with its model (a failed download) is said in a card.
  useEffect(() => {
    if (!status) return;
    if (status.error) reportError("voice:model-state", "The voice model has a problem", status.error);
    else clearError("voice:model-state");
  }, [status?.error]);

  const act = async (action: () => Promise<VoiceStatus>, failure: string) => {
    setBusy(true);
    try {
      setStatus(await action());
      clearError("voice:model");
    } catch (reason) {
      reportError("voice:model", failure, reasonText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <Card title="Voice model" description="Speech is turned into text by the Incord engine on this computer, with its own model. Nothing leaves the machine.">
        <SettingRow
          label={status?.model || "Speech-to-text model"}
          description={modelDescription(status, unreachable)}
        >
          {!status ? (
            unreachable ? null : <LoaderCircle className="size-4 animate-spin text-content/45" />
          ) : !status.available ? null : status.downloading ? (
            <span className="text-[12px] tabular-nums text-content/60">
              {Math.round(status.progress * 100)}%
            </span>
          ) : status.installed ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (window.confirm("Remove the voice model? The microphone stops working until it is downloaded again.")) {
                  void act(removeVoiceModel, "Couldn't remove the voice model");
                }
              }}
              className="h-7 rounded-md border border-content/15 px-3 text-[12px] text-content/80 hover:border-content/30 hover:bg-content/10 hover:text-content disabled:opacity-40"
            >
              Remove
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void act(downloadVoiceModel, "Couldn't download the voice model")}
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-content px-3 text-[12px] font-medium text-background-base hover:bg-content/80 disabled:opacity-40"
            >
              {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
              Download{status.sizeBytes ? ` · ${megabytes(status.sizeBytes)}` : ""}
            </button>
          )}
        </SettingRow>
        {status?.downloading ? (
          <div className="px-4 pb-3.5">
            <div className="h-1.5 overflow-hidden rounded bg-content/8">
              <div
                className="h-full rounded bg-accent transition-[width] duration-500 ease-out"
                style={{ width: `${Math.max(2, status.progress * 100)}%` }}
              />
            </div>
          </div>
        ) : null}
      </Card>

      <Card title="Dictation" description="How the microphone in the chat box behaves.">
        <SettingRow label="Language" description="What you will speak. System uses this computer's language.">
          <SearchableSelect
            variant="pill"
            align="end"
            label="Dictation language"
            value={prefs.language}
            options={VOICE_LANGUAGES}
            onChange={saveVoiceLanguage}
          />
        </SettingRow>
        <SettingRow
          label="Say “send” to send"
          description="Ending with “send”, “go” or “submit” sends the message instead of typing the word."
        >
          <Switch label="Say send to send" on={prefs.spokenSend} onChange={saveSpokenSend} />
        </SettingRow>
      </Card>

      <Card
        title="Replies"
        description="Hear the open conversation's replies and approval requests, with this computer's own voices. Long replies are summarized; code and paths are left on screen."
      >
        <SettingRow
          label="Read replies aloud"
          description={
            speechAvailable()
              ? "Hands-free stops listening while a reply is read, then listens again. Press the microphone to interrupt."
              : "This computer offers no voices to Watchman."
          }
        >
          <Switch label="Read replies aloud" on={prefs.readAloud} onChange={saveReadAloud} />
        </SettingRow>
        <SettingRow label="Voice" description="Which of this computer's voices reads replies.">
          <span className="flex items-center gap-2">
            <SearchableSelect
              variant="pill"
              align="end"
              label="Reply voice"
              value={prefs.speechVoice}
              options={[
                { value: "", label: "System voice" },
                ...voices.map((name) => ({ value: name, label: name })),
              ]}
              onChange={saveSpeechVoice}
            />
            <button
              type="button"
              disabled={!speechAvailable()}
              onClick={() =>
                void speak("This is how replies will sound.", {
                  voiceName: prefs.speechVoice || undefined,
                })
              }
              className="h-7 rounded-md border border-content/15 px-3 text-[12px] text-content/80 hover:border-content/30 hover:bg-content/10 hover:text-content disabled:opacity-40"
            >
              Try
            </button>
          </span>
        </SettingRow>
      </Card>
    </div>
  );
}

/** The system's voices, which some systems only list after a moment. */
function useSpeechVoices(): string[] {
  const [voices, setVoices] = useState<string[]>(speechVoices);
  useEffect(() => {
    if (!speechAvailable()) return;
    const update = () => setVoices(speechVoices());
    window.speechSynthesis.addEventListener("voiceschanged", update);
    update();
    return () => window.speechSynthesis.removeEventListener("voiceschanged", update);
  }, []);
  return voices;
}

function modelDescription(status: VoiceStatus | null, unreachable: boolean): string {
  if (!status) return unreachable ? "Shown once the Incord engine answers." : "Checking the Incord engine…";
  if (!status.available) {
    return "This Incord engine has no voice support yet. Once it does, the model can be downloaded here.";
  }
  if (status.downloading) return "Downloading… you can keep working.";
  if (status.installed) return `Installed${status.sizeBytes ? ` · ${megabytes(status.sizeBytes)}` : ""}. The microphone in the chat box is ready.`;
  return "Not downloaded. The microphone in the chat box needs it.";
}

function Card({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section>
      <div className="pb-2.5">
        <h2 className="text-[13px] font-semibold text-content">{title}</h2>
        <p className="mt-1 text-[12px] leading-relaxed text-content/45">{description}</p>
      </div>
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/3">{children}</div>
    </section>
  );
}

function SettingRow({
  label,
  description,
  children,
}: {
  label: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-6 border-b border-content/5 px-4 py-3.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-content">{label}</div>
        <p className="mt-1 text-[12px] leading-relaxed text-content/45">{description}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}
