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
  return new Promise((resolve) => {
    pendingSignIn = {
      message,
      provide: (token) => {
        pendingSignIn = null;
        resolve(token);
      },
    };
  });
}

/** The sign-in waiting for a token, if any. */
export function signInRequest(): SignIn | null {
  return pendingSignIn;
}

/** Tests only: back to the desktop window's state. */
export function resetWebMode() {
  webClient = false;
  pendingSignIn = null;
}
