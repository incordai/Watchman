import type { ReactNode } from "react";
import { IS_ANDROID, IS_IOS } from "../../platform/tauri/platform";
import { forgetDeviceToken } from "../../platform/web/deviceToken";
import { PhoneHeader } from "./PhoneParts";

/**
 * Connection, home-screen install and sign-out. Sign-out forgets this phone's
 * token (`platform/web/deviceToken.ts`) and reloads to the sign-in page; the
 * device stays allowed until it is revoked on the desktop.
 */
export function PhoneMore() {
  // A phone adds a page to its home screen only when it is served over https.
  const secure = location.protocol === "https:";
  /** Opened from the home screen rather than in the browser. */
  const installed = window.matchMedia("(display-mode: standalone)").matches;

  return (
    <>
      <PhoneHeader title="More" />
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        <Section title="Connected to">
          <Row label="Computer" value={location.host} />
          <Row
            label="Connection"
            value={secure ? "Encrypted (https)" : "Not encrypted (http)"}
          />
          {secure ? null : (
            <p className="px-4 pb-3 text-[13px] leading-5 text-content/55">
              Use this only on a network you trust. For use from anywhere, reach
              your computer over https, for example through a private network or
              a reverse proxy.
            </p>
          )}
        </Section>

        <Section title="On your home screen">
          <p className="px-4 py-3 text-[14px] leading-5 text-content/75">
            {installed
              ? "Watchman is on your home screen."
              : !secure
                ? "Phones add apps to the home screen only from an https page. Once you reach Watchman over https, add it from your browser's menu."
                : IS_IOS
                  ? "In Safari, tap Share, then Add to Home Screen."
                  : IS_ANDROID
                    ? "In Chrome, open the menu (⋮), then Add to Home screen or Install app."
                    : "Use your browser's menu to add this page to your home screen."}
          </p>
        </Section>

        <Section title="This phone">
          <p className="px-4 pt-3 text-[13px] leading-5 text-content/55">
            Signing out forgets this phone's token here. To stop it connecting
            at all, revoke it on your desktop in Settings › Phones &amp;
            devices.
          </p>
          <div className="px-4 py-3">
            <button
              type="button"
              onClick={() => {
                forgetDeviceToken();
                location.reload();
              }}
              className="h-11 w-full rounded-lg border border-red-400/40 text-[15px] text-red-400 active:bg-red-400/10"
            >
              Sign out
            </button>
          </div>
        </Section>
      </div>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h2 className="px-4 pb-1.5 text-[12px] font-medium uppercase tracking-wide text-content/45">
        {title}
      </h2>
      <div className="border-y border-stroke bg-content/[0.03]">{children}</div>
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3 text-[14px]">
      <span className="text-content/60">{label}</span>
      <span className="min-w-0 truncate text-right font-medium">{value}</span>
    </div>
  );
}
