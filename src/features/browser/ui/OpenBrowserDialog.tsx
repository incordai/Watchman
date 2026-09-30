import { useState, type FormEvent } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { reasonText } from "../../notifications/model/errorNotices";
import { lastBrowserUrl, openBrowser, rememberBrowserUrl } from "../model/designCapture";

const field =
  "h-9 rounded-md border border-content/10 bg-background-base px-2.5 text-[13px] outline-none focus:border-content/25 disabled:opacity-50";

/** Asks for an address and opens it in Watchman Browser. */
export function OpenBrowserDialog({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState(lastBrowserUrl);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!url.trim() || opening) return;
    setOpening(true);
    setError(null);
    openBrowser(url)
      .then(() => {
        rememberBrowserUrl(url);
        onClose();
      })
      .catch((reason: unknown) => {
        setError(reasonText(reason));
        setOpening(false);
      });
  };

  return (
    <Modal title="Open Browser" size="sm" onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3 p-4 text-[12px]">
        <label className="flex flex-col gap-1.5">
          <span>Address</span>
          <input
            autoFocus
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="localhost:5173 or https://…"
            spellCheck={false}
            disabled={opening}
            className={field}
          />
        </label>
        <p className="text-[11px] text-content/45">
          Use <span className="font-medium text-content/70">Pick element</span> in the page's corner bar to
          send an element's HTML, styles and React component to this window's chat.
        </p>
        {error ? (
          <p role="alert" className="text-[12px] text-red-400">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md px-3 py-1.5 hover:bg-content/8 active:scale-[0.97]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!url.trim() || opening}
            className="inline-flex items-center gap-1.5 rounded-md bg-content px-3 py-1.5 text-[12px] font-medium text-background-base disabled:opacity-40 active:scale-[0.97]"
          >
            {opening ? "Opening…" : "Open"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
