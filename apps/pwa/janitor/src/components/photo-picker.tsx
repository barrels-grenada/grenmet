"use client";

import { useRef, useState } from "react";
import { SECONDARY_BUTTON } from "@/components/buttons";
import { CameraIcon } from "@/components/icons";

/**
 * "Take a photo": opens the phone's camera (a file input, so no camera
 * permission is needed here) and hands the picture over. Shows the sentence it
 * is given when the photo could not be kept.
 */
export function PhotoPicker(props: {
  /** The full name for a screen reader; shown too, unless `short` is given. */
  readonly label: string;
  readonly onPhoto: (file: File) => Promise<string | null>;
  /** The word on a small button in a list. It must be part of `label`. */
  readonly short?: string;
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
        className="hidden"
        onChange={(event) => void chosen(event.target.files?.[0])}
        ref={input}
        tabIndex={-1}
        type="file"
      />
      <button
        aria-label={props.short && !busy ? props.label : undefined}
        className={
          props.short ? SECONDARY_BUTTON : `${SECONDARY_BUTTON} min-h-18`
        }
        disabled={busy}
        onClick={() => input.current?.click()}
        type="button"
      >
        <CameraIcon />
        {busy ? "Saving the photo…" : (props.short ?? props.label)}
      </button>
      {message ? (
        <p className="text-pwa-bad text-base" role="alert">
          {message}
        </p>
      ) : null}
    </div>
  );
}
