import { useState } from "react";
import { OWNER_CONSOLE_ORIGIN } from "../../../config/engineApi";
import { clearError, reportError } from "../../notifications/model/errorNotices";
import { errorText, fetchBindings } from "../../team/model/teamEngine";
import { Block, Card, PRIMARY_BUTTON, Row, SecretBox } from "../../team/ui/parts";
import { createPhonePairingCode, phonePairScope } from "../model/phonePairing";
import { useMemoryServer } from "./CloudAccount";

/**
 * Settings › Account › Your phone — where the phone's owner console says the
 * pairing code comes from ("Account → Your phone"). A code is minted on demand
 * and shown once; the phone types it into its console and can then answer
 * decision cards. Needs this machine linked to an account (cloud sync on),
 * because the account's server mints and redeems the code. Shown by
 * `AccountPage.tsx`; the minting is `model/phonePairing.ts`.
 */
export function PhonePairingCard({ linked }: { linked: boolean }) {
  const server = useMemoryServer();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  const pair = async () => {
    if (busy) return;
    setBusy(true);
    setCode("");
    try {
      const scope = phonePairScope(await fetchBindings());
      if (!scope) throw new Error("This machine isn't signed in to an account to pair the phone into.");
      setCode((await createPhonePairingCode(scope)).code);
      clearError("account:phone-pair");
    } catch (reason) {
      reportError("account:phone-pair", "Couldn't make a pairing code", errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  // Incord Cloud's console is known from the build; an own server's is wherever that server serves it.
  const consoleUrl = server.kind === "incord" ? OWNER_CONSOLE_ORIGIN : "";

  return (
    <Card
      title="Your phone"
      description="Pair your phone so it can answer your agents' decision cards when you're away from this computer."
    >
      {!linked ? (
        <Block>
          <span className="text-[12px] text-content/45">
            Sign in and turn on cloud sync above first: your account's server makes the pairing code and the phone
            redeems it there.
          </span>
        </Block>
      ) : (
        <>
          <Row
            label="Pair a phone"
            description={
              consoleUrl
                ? `On your phone, open ${consoleUrl} and enter the code there.`
                : "On your phone, open the owner console your server serves and enter the code there."
            }
          >
            <button type="button" className={PRIMARY_BUTTON} disabled={busy} onClick={() => void pair()}>
              {busy ? "Making a code…" : "Get a pairing code"}
            </button>
          </Row>
          {code ? (
            <Block>
              <SecretBox
                label="Pairing code"
                value={code}
                warning="Type it into the console on your phone. It lasts one hour and works twice: on iPhone the browser and the home-screen app sign in separately, so one phone uses both."
              />
            </Block>
          ) : null}
        </>
      )}
    </Card>
  );
}
