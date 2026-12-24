"use client";

import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/buttons";
import { TickIcon, WaitingIcon, WarningIcon } from "@/components/icons";
import { PhotoPicker } from "@/components/photo-picker";
import { BackButton, Foot, ScreenTitle } from "@/components/screen-parts";
import type { Stay } from "@/lib/day";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import { sinceText } from "@/lib/times";

function photoLine(waiting: number, sent: number): string | null {
  if (waiting > 0) {
    return waiting === 1
      ? "1 photo kept, sends by itself"
      : `${waiting} photos kept, send by themselves`;
  }
  if (sent > 0) {
    return sent === 1 ? "1 photo sent" : `${sent} photos sent`;
  }
  return null;
}

/**
 * One place, one screen: since when, a photo, "something is wrong here" and
 * "Done here". Opened by a scan, or from the area's card on Today.
 */
export function AreaScreen(props: {
  readonly busy: boolean;
  readonly notice: string | null;
  readonly now: Date;
  readonly onBack: () => void;
  readonly onDone: () => void;
  /** Absent when photos are not set up for the company. */
  readonly onPhoto?: (file: File) => Promise<string | null>;
  /** Absent when the area is on none of today's shifts: the server would refuse. */
  readonly onProblem?: () => void;
  /** Photos of this visit the server has taken since this screen opened. */
  readonly photosSent: number;
  readonly photosWaiting: number;
  readonly problem: Problem | null;
  /** Why the server refused the scan after it had waited for signal. */
  readonly refused: string | null;
  readonly stay: Stay;
}) {
  const { stay } = props;
  const photos = photoLine(props.photosWaiting, props.photosSent);
  return (
    <section
      aria-labelledby="area-title"
      className="flex flex-1 flex-col gap-5"
    >
      <BackButton onBack={props.onBack} to="Today" />
      <div className="flex flex-col gap-2">
        <ScreenTitle className="break-words" id="area-title">
          <span className="block text-lg leading-snug font-medium">
            {stay.onShift ? "You are in" : "Still open from earlier"}
          </span>{" "}
          <span className="block text-[2.375rem] leading-[1.1] font-bold tracking-tight">
            {stay.areaName}
          </span>
        </ScreenTitle>
        <p className="text-lg font-semibold">
          {sinceText(stay.startedAt, props.now)}
        </p>
      </div>
      {props.notice ? (
        <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
          {props.notice}
        </p>
      ) : null}
      {props.refused ? (
        <p
          className="border-pwa-bad text-pwa-bad rounded-xl border-2 p-4 text-lg font-semibold"
          role="alert"
        >
          {props.refused}
        </p>
      ) : null}
      {stay.ref.kind === "scan" && !props.refused ? (
        <p
          className="flex items-start gap-2 text-base font-semibold"
          role="status"
        >
          <WaitingIcon />
          Your scan is saved on this phone. It sends by itself.
        </p>
      ) : null}
      {props.onPhoto && !props.refused ? (
        <PhotoPicker label="Take a photo" onPhoto={props.onPhoto} />
      ) : null}
      <p className="contents" role="status">
        {photos ? (
          <span className="flex items-center gap-2 text-base font-semibold">
            {props.photosWaiting > 0 ? <WaitingIcon /> : <TickIcon />}
            {photos}
          </span>
        ) : null}
      </p>
      {props.onProblem ? (
        <button
          className={`${SECONDARY_BUTTON} min-h-18`}
          onClick={props.onProblem}
          type="button"
        >
          <WarningIcon />
          Something is wrong here
        </button>
      ) : null}
      <Foot>
        {props.problem ? (
          <p className="text-pwa-bad text-lg font-semibold" role="alert">
            {problemMessage(props.problem)}
          </p>
        ) : null}
        {props.refused ? (
          <button
            className={PRIMARY_BUTTON}
            onClick={props.onBack}
            type="button"
          >
            Back to Today
          </button>
        ) : (
          <button
            className={`${PRIMARY_BUTTON} min-h-26 rounded-2xl text-[1.75rem] font-bold`}
            disabled={props.busy}
            onClick={props.onDone}
            type="button"
          >
            {props.busy ? "Saving…" : "Done here"}
          </button>
        )}
      </Foot>
    </section>
  );
}
