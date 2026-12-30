"use client";

import { checkSignIn } from "@barrelsgd/admin-kit/lib/session-lock";
import { useRef, useState } from "react";
import { LINK } from "@/components/controls";
import { PhotoField } from "@/components/photo-field";
import { useUnsentPhoto } from "@/components/use-unsent-photo";
import { useWriter } from "@/components/writer";
import { PHOTO_FAILED, PHOTO_STAYS } from "@/lib/photo-rules";
import { useSameSend } from "@/lib/same-send";

/** While it is on its way nothing else can be done with the photo: it must end. */
const ATTACH_TIMEOUT_MS = 30_000;

/** The same send goes out again under its own key, so it cannot count twice. */
const NOT_KNOWN =
  "No answer came back, so we do not know whether the photo is on the work order. Send it again: it will not be added twice.";

const NOT_YET = "The photo is not on the work order yet. Try again.";
const SIGNED_OUT =
  "The photo is not on the work order yet. Your session ended: sign in again in a new tab, then press Try again.";

/** Photos of the work: taken, sent and put on the order in one go. */
export function OrderPhotos({
  action,
  address,
  number,
}: Readonly<{
  /** `/api/org/<org>/work/<id>/photo`. */
  action: string;
  /** `/api/photos/<org>`. */
  address: string;
  number: string;
}>) {
  const writer = useWriter();
  const send = useSameSend();
  const [added, setAdded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  /** Sent, but not on the order yet. */
  const [waiting, setWaiting] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [left, setLeft] = useState(false);

  // Leaving now would lose the photo, also when another form reloads the page.
  const words = useRef<HTMLParagraphElement>(null);
  useUnsentPhoto(waiting !== null, words);

  async function attach(id: string) {
    setBusy(true);
    setProblem(null);
    setWaiting(id);
    try {
      const response = await fetch(action, {
        body: JSON.stringify({ file_id: id, request: send.for(id).id, writer }),
        headers: { "content-type": "application/json" },
        method: "POST",
        signal: AbortSignal.timeout(ATTACH_TIMEOUT_MS),
      });
      if (response.status === 401) {
        setProblem(checkSignIn() ? NOT_YET : SIGNED_OUT);
        setBusy(false);
        return;
      }
      const said = (await response.json()) as {
        kind?: string;
        message?: string;
      };
      if (said.kind === "ok") {
        send.wentIn();
        setWaiting(null);
        setAdded((now) => [...now, id]);
      } else {
        setProblem(said.message ?? PHOTO_FAILED);
      }
    } catch {
      setProblem(NOT_KNOWN);
    }
    setBusy(false);
  }

  return (
    <div className="space-y-2">
      {waiting === null ? (
        <PhotoField
          about={`Work order ${number}`}
          address={address}
          busy={busy}
          fixed
          ids={added}
          onBusy={setBusy}
          onChange={(ids) => {
            const id = ids.at(-1);
            if (id) attach(id);
          }}
          product="workorders"
        />
      ) : null}
      {problem ? (
        <p className="outline-none" ref={words} role="alert" tabIndex={-1}>
          {problem}
        </p>
      ) : null}
      {waiting && !busy ? (
        <div className="flex flex-wrap gap-2">
          <button
            className={LINK}
            onClick={() => attach(waiting)}
            type="button"
          >
            Try again
          </button>
          <button
            className={LINK}
            onClick={() => {
              send.wentIn();
              setWaiting(null);
              setProblem(null);
              setLeft(true);
            }}
            type="button"
          >
            Leave it out
          </button>
        </div>
      ) : null}
      {left && !waiting ? <p role="status">{PHOTO_STAYS}</p> : null}
      {waiting && !problem ? (
        <p className="outline-none" ref={words} role="status" tabIndex={-1}>
          Putting the photo on the work order…
        </p>
      ) : null}
    </div>
  );
}
