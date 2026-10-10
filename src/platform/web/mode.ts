// Whether this page is the web client (the app in a browser, talking to
// Watchman over the WebSocket bridge) rather than the desktop window, and the
// sign-in it may be waiting on. `install.ts` sets this up before anything else
// runs; the rest of the app only reads it.

type SignIn = {
  /** Why it is asked again, when a token was refused. */
  message?: string;
  provide: (token: string) => void;
};

let webClient = false;
let pendingSignIn: SignIn | null = null;
let signedIn: Promise<void> = Promise.resolve();

/** Called once by `install.ts` when it puts the bridge in place. */
export function markWebClient() {
  webClient = true;
}

/** True in a browser on the bridge; false in the desktop window. */
export function isWebClient(): boolean {
  return webClient;
}

/**
 * A device token the page still needs before the bridge can connect. The
 * promise resolves with the token the sign-in page hands to `provide`.
 */
export function requestSignIn(message?: string): Promise<string> {
  const token = new Promise<string>((resolve) => {
    pendingSignIn = {
      message,
      provide: (value) => {
        pendingSignIn = null;
        resolve(value);
      },
    };
  });
  signedIn = token.then(() => undefined);
  return token;
}

/**
 * Settles once the page has a token to connect with: at once when it already
 * had one, else when the sign-in page provides it. The app renders after
 * this (`main.tsx` `bootDesktop`), so it never replaces the sign-in page early.
 */
export function whenSignedIn(): Promise<void> {
  return signedIn;
}

/** The sign-in waiting for a token, if any. */
export function signInRequest(): SignIn | null {
  return pendingSignIn;
}

// Commands the page called that the web client can't carry (`install.ts`
// reports them from the bridge), in the order first seen. Shown by
// `app/web/WebUnsupportedNotice.tsx`.
let unsupported: readonly string[] = [];
const unsupportedListeners = new Set<() => void>();

export function reportUnsupported(command: string) {
  if (unsupported.includes(command)) return;
  unsupported = [...unsupported, command];
  for (const listener of unsupportedListeners) listener();
}

export function unsupportedCommands(): readonly string[] {
  return unsupported;
}

export function subscribeUnsupported(listener: () => void) {
  unsupportedListeners.add(listener);
  return () => {
    unsupportedListeners.delete(listener);
  };
}

/** Tests only: back to the desktop window's state. */
export function resetWebMode() {
  webClient = false;
  pendingSignIn = null;
  signedIn = Promise.resolve();
  unsupported = [];
}
