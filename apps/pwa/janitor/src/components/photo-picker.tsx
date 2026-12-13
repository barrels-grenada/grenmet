"use client";

import { useRef, useState } from "react";
import { SECONDARY_BUTTON } from "@/components/buttons";

/**
 * "Add photo": opens the phone's camera (a file input, so no camera permission
 * is needed here) and hands the picture over. Shows the sentence it is given
 * when the photo could not be kept.
 */
export function PhotoPicker(props: {
  readonly label: string;
  readonly onPhoto: (file: File) => Promise<string | null>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function chosen(file: File | undefined) {
    if (!file || busy) {
      return;
    }
    setBusy(true);
    setMessage(await props.onPhoto(file));
    setBusy(false);
    if (input.current) {
      input.current.value = "";
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <input
        accept="image/*"
        aria-label={props.label}
        capture="environment"
        className="sr-only"
        onChange={(event) => void chosen(event.target.files?.[0])}
        ref={input}
        tabIndex={-1}
        type="file"
      />
      <button
        className={SECONDARY_BUTTON}
        disabled={busy}
        onClick={() => input.current?.click()}
        type="button"
      >
        {busy ? "Saving the photo…" : props.label}
      </button>
      {message ? (
        <p className="text-pwa-bad text-base" role="alert">
          {message}
        </p>
      ) : null}
    </div>
  );
}
