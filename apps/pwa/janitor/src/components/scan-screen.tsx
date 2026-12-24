"use client";

import { BarcodeCamera } from "@barrelsgd/pwa-kit/components/barcode-camera";
import { useEffect, useRef, useState } from "react";
import { BackButton, ScreenTitle } from "@/components/screen-parts";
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

// One array for good: a new one on each paint would start the camera again.
const FORMATS = ["qr_code"] as const;

/**
 * The camera for an area label, as big as the screen. A label read goes to
 * `onToken` once; the camera stays until the cleaner goes back, so a refused
 * scan never dead-ends.
 */
export function ScanScreen(props: {
  readonly busy: boolean;
  /** The next area on the list, so the cleaner knows which door. */
  readonly next: string | null;
  readonly onBack: () => void;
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

  let line = props.next ? (
    <p className="text-lg font-semibold">Next: {props.next}</p>
  ) : null;
  if (props.busy) {
    line = (
      <p className="text-lg font-semibold" role="status">
        Recording your visit…
      </p>
    );
  } else if (notLabel) {
    line = (
      <p className="text-pwa-bad text-lg font-semibold" role="alert">
        That is not an area label. Scan the label on the area.
      </p>
    );
  } else if (props.problem) {
    line = (
      <p className="text-pwa-bad text-lg font-semibold" role="alert">
        {problemMessage(props.problem)}
      </p>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
      <BarcodeCamera
        formats={FORMATS}
        onRead={handleRead}
        screen={{
          byHand: (
            <p className="text-lg">
              Or leave Janitor and open this phone's own camera. Point it at the
              label and open the link: your visit starts here.
            </p>
          ),
          leading: <BackButton onBack={props.onBack} to="Today" />,
          light: "Light",
          retry: "Try the camera again",
          title: <ScreenTitle>Point at the label by the door</ScreenTitle>,
        }}
        text={CAMERA_TEXT}
      />
      <div className="min-h-14">{line}</div>
    </div>
  );
}
