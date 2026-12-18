"use client";

import { BarcodeCamera } from "@barrelsgd/pwa-kit/components/barcode-camera";
import { useEffect, useRef, useState } from "react";
import { SECONDARY_BUTTON } from "@/components/buttons";
import { labelToken } from "@/lib/label";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";

const CAMERA_TEXT = {
  hint: "Hold the area's label inside the frame. The camera is used only to read it.",
  insecure:
    "The camera only works on a secure (https) address. Open Janitor from its https link.",
  privacy: "Nothing is sent except the label it reads.",
  region: "Area label scanner",
  start: "Start the camera",
  video: "Camera view for reading an area label",
} as const;

/**
 * The camera for an area label. A label read goes to `onToken` once; the camera
 * stays on screen until the cleaner closes it, so a refused scan never dead-ends.
 */
export function ScanPanel(props: {
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onToken: (token: string) => void;
  readonly problem: Problem | null;
}) {
  const [notLabel, setNotLabel] = useState(false);
  const last = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
      }
    },
    []
  );

  function handleRead(value: string) {
    if (props.busy || last.current === value) {
      return;
    }
    last.current = value;
    const token = labelToken(value);
    if (token === null) {
      setNotLabel(true);
      // The same bad code alerts again on the next read.
      last.current = null;
      return;
    }
    setNotLabel(false);
    props.onToken(token);
    // The same label can be tried again after a short pause (a refused scan).
    if (timer.current !== null) {
      clearTimeout(timer.current);
    }
    timer.current = setTimeout(() => {
      last.current = null;
    }, 3000);
  }

  return (
    <section
      aria-labelledby="scan-title"
      className="bg-pwa-surface flex flex-col gap-3 rounded-xl p-4"
    >
      <h3 className="text-lg font-semibold" id="scan-title">
        Scan an area label
      </h3>
      <BarcodeCamera
        formats={["qr_code"]}
        onRead={handleRead}
        text={CAMERA_TEXT}
      />
      {props.busy ? (
        <p className="text-lg" role="status">
          Recording your visit…
        </p>
      ) : null}
      {notLabel ? (
        <p className="text-pwa-bad text-lg" role="alert">
          That is not an area label. Scan the label on the area.
        </p>
      ) : null}
      {props.problem ? (
        <p className="text-pwa-bad text-lg" role="alert">
          {problemMessage(props.problem)}
        </p>
      ) : null}
      <button
        className={SECONDARY_BUTTON}
        onClick={props.onClose}
        type="button"
      >
        Close the camera
      </button>
    </section>
  );
}
