// Which layout the web client starts in. Read once by `main.tsx`: a phone gets
// the phone app (`PhoneApp.tsx`), anything wider the desktop layout (`App.tsx`).
// The desktop window never asks; it is always the desktop layout.

/** Narrower than a small tablet held upright. */
export const PHONE_QUERY = "(max-width: 767px)";

export function wantsPhoneLayout(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(PHONE_QUERY).matches
  );
}
