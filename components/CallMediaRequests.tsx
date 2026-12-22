"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { MediaRequests } from "@/lib/classroom";

/** Only content inside the full-screen element or the open modal can be seen and clicked. */
function visibleLayer(): Element {
  return (
    document.fullscreenElement ||
    [...document.querySelectorAll("dialog[open]")].at(-1) ||
    document.body
  );
}

/** A host can ask, but only the participant's own click starts their microphone or camera. */
export function CallMediaRequests({
  requests,
  busy,
  error,
  onAccept,
  onDecline,
}: {
  requests: MediaRequests;
  busy: boolean;
  error: string;
  onAccept: (kind: "mic" | "camera") => void;
  onDecline: (kind: "mic" | "camera") => void;
}) {
  const [layer, setLayer] = useState<Element>(visibleLayer),
    [tried, setTried] = useState(false);
  useEffect(() => {
    const update = () => setLayer(visibleLayer());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    document.addEventListener("fullscreenchange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("fullscreenchange", update);
    };
  }, []);
  return createPortal(
    <section
      aria-label="Requests from the host"
      className="fixed left-1/2 top-16 z-[80] w-[min(360px,calc(100vw-24px))] -translate-x-1/2 space-y-3 rounded-xl border border-neutral-700 bg-neutral-900 p-3 text-white shadow-2xl"
    >
      {(["mic", "camera"] as const).map((kind) => {
        const device = kind === "mic" ? "microphone" : "camera";
        return requests[kind] ? (
          <div key={kind} className="space-y-2">
            <p role="alert" className="break-words text-sm">
              {requests[kind]} asked you to turn on your {device}.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                className="rounded-lg ui-primary px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
                onClick={() => {
                  setTried(true);
                  onAccept(kind);
                }}
              >
                Turn on {device}
              </button>
              <button
                type="button"
                className="rounded-lg border border-neutral-700 px-3 py-2 text-xs hover:bg-neutral-800"
                aria-label={`Keep ${device} off`}
                onClick={() => onDecline(kind)}
              >
                Keep off
              </button>
            </div>
          </div>
        ) : null;
      })}
      {tried && error && (
        <p role="alert" className="text-xs text-neutral-300">
          {error}
        </p>
      )}
    </section>,
    layer,
  );
}
