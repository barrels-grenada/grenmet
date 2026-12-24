"use client";

import { InstallHint } from "@barrelsgd/pwa-kit/components/install-hint";
import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useState } from "react";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/components/buttons";
import {
  DownIcon,
  ForwardIcon,
  ScanIcon,
  TickIcon,
  WaitingIcon,
} from "@/components/icons";
import { PhotoPicker } from "@/components/photo-picker";
import { Foot, ScreenTitle } from "@/components/screen-parts";
import { WaitingWork } from "@/components/waiting-work";
import type { Day, DoneArea, NextArea, ShiftDay, Stay } from "@/lib/day";
import { nextArea } from "@/lib/day";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import { byText, clockText, sinceText, timeText } from "@/lib/times";
import type { WorkPayload } from "@/lib/work-queue";

type AddPhoto = (done: DoneArea, file: File) => Promise<string | null>;

/** What each shift's clock-in needs. */
export interface ClockInState {
  readonly clockedIn: ReadonlySet<string>;
  readonly onClockIn: (shiftId: string) => void;
  readonly pendingId: string | null;
  readonly problem: {
    readonly shiftId: string;
    readonly problem: Problem;
  } | null;
}

/** A shift's clock-in: a live region that is always mounted, the button and any refusal. */
function ClockInRow(props: {
  readonly clock: ClockInState;
  readonly item: ShiftDay;
}) {
  const { clock } = props;
  const { on, shift } = props.item;
  const clockedIn = clock.clockedIn.has(shift.id);
  const problem =
    clock.problem?.shiftId === shift.id ? clock.problem.problem : null;
  return (
    <>
      <div className={clockedIn ? undefined : "sr-only"} role="status">
        {clockedIn ? (
          <p className="flex items-center gap-2 text-base font-semibold">
            <TickIcon />
            You are clocked in.
          </p>
        ) : null}
      </div>
      {!clockedIn && on ? (
        <button
          aria-label={`Clock in, ${shift.shiftName}`}
          className={SECONDARY_BUTTON}
          disabled={clock.pendingId !== null}
          onClick={() => clock.onClockIn(shift.id)}
          type="button"
        >
          {clock.pendingId === shift.id ? "Clocking in…" : "Clock in"}
        </button>
      ) : null}
      {problem ? (
        <p className="text-pwa-bad text-lg" role="alert">
          {problemMessage(problem)}
        </p>
      ) : null}
    </>
  );
}

/** The area being cleaned now: one tap back into it. */
function StayCard(props: {
  readonly now: Date;
  readonly onEnter: (stay: Stay) => void;
  readonly stay: Stay;
}) {
  const { stay } = props;
  return (
    <button
      className="border-pwa-accent flex w-full items-center gap-3 rounded-2xl border-3 p-4 text-left active:opacity-80"
      onClick={() => props.onEnter(stay)}
      type="button"
    >
      <span className="min-w-0 flex-1 text-base">
        <span className="block">
          {stay.onShift ? "You are in" : "Still open from earlier"}
        </span>{" "}
        <span className="block text-[1.75rem] leading-tight font-bold tracking-tight break-words">
          {stay.areaName}
        </span>{" "}
        <span className="mt-1 block font-semibold">
          {sinceText(stay.startedAt, props.now)}
        </span>
      </span>
      <ForwardIcon />
    </button>
  );
}

function DoneRow(props: {
  readonly done: DoneArea;
  readonly now: Date;
  readonly onPhoto?: AddPhoto;
}) {
  const { done, onPhoto } = props;
  return (
    <li className="border-pwa-rule flex items-start justify-between gap-3 border-t py-3">
      <div className="min-w-0 flex-1 text-base">
        <p className="text-lg leading-snug font-bold break-words">
          {done.area.name}
        </p>
        <p className="mt-0.5 flex items-center gap-1.5">
          {done.completedAt ? <TickIcon /> : <WaitingIcon />}
          {done.completedAt
            ? `Done ${timeText(done.completedAt)}`
            : "Done, waiting to send"}
        </p>
        {done.completedAt && done.area.dueAt ? (
          <p>{byText(done.area.dueAt, props.now, "Next round by")}</p>
        ) : null}
      </div>
      {onPhoto ? (
        <PhotoPicker
          label={`Add a photo, ${done.area.name}`}
          onPhoto={(file) => onPhoto(done, file)}
          short="Photo"
        />
      ) : null}
    </li>
  );
}

/** Finished areas, folded away behind their number. */
function DoneAreas(props: {
  readonly item: ShiftDay;
  readonly now: Date;
  readonly onPhoto?: AddPhoto;
}) {
  const [open, setOpen] = useState(false);
  const { done, shift } = props.item;
  if (done.length === 0) {
    return null;
  }
  const id = `done-${shift.id}`;
  return (
    <div className="border-pwa-rule border-y">
      <button
        aria-controls={id}
        aria-expanded={open}
        className="flex min-h-14 w-full items-center justify-between gap-3 py-3 text-left text-lg font-bold active:opacity-80"
        onClick={() => setOpen(!open)}
        type="button"
      >
        {done.length} done
        {open ? <DownIcon /> : <ForwardIcon />}
      </button>
      <ul hidden={!open} id={id}>
        {done.map((item) => (
          <DoneRow
            done={item}
            key={item.area.id}
            now={props.now}
            onPhoto={props.onPhoto}
          />
        ))}
      </ul>
    </div>
  );
}

function shiftHours(item: ShiftDay): string {
  const { endsAt, shiftName, startsAt } = item.shift;
  return item.on
    ? `${shiftName} until ${clockText(endsAt)}`
    : `${shiftName}, ${clockText(startsAt)} to ${clockText(endsAt)}`;
}

function ShiftSection(props: {
  readonly clock: ClockInState;
  readonly item: ShiftDay;
  /** The one area to go to now, when it is on this shift and nobody is in an area. */
  readonly next: NextArea | null;
  readonly now: Date;
  readonly onDonePhoto?: AddPhoto;
}) {
  const { item, next, now } = props;
  const { shift } = item;
  const rest = item.todo.filter((area) => area.id !== next?.area.id);
  return (
    <section
      aria-label={`${shift.shiftName}, ${shift.zoneName}`}
      className="flex flex-col gap-4"
    >
      <div className="text-base break-words">
        <h3 className="text-pwa-muted">
          {shiftHours(item)}, {shift.zoneName}
        </h3>
        {shift.note ? <p>{shift.note}</p> : null}
      </div>
      <ClockInRow clock={props.clock} item={item} />
      {next ? (
        <div className="border-pwa-accent rounded-2xl border-3 p-4">
          <p className="text-base">
            {next.again ? "Go here again" : "Go here next"}
          </p>
          <p className="text-[1.75rem] leading-tight font-bold tracking-tight break-words">
            {next.area.name}
          </p>
          {next.area.dueAt ? (
            <p className="mt-1 text-base font-semibold">
              {byText(next.area.dueAt, now)}
            </p>
          ) : null}
        </div>
      ) : null}
      {shift.areas.length === 0 ? (
        <p className="text-lg">
          No areas are set for this shift. Ask your supervisor.
        </p>
      ) : null}
      {rest.length > 0 ? (
        <ul aria-label="Not scanned yet">
          {rest.map((area) => (
            <li
              className="border-pwa-rule flex min-h-14 flex-wrap items-center justify-between gap-x-3 border-t py-3 text-lg leading-snug font-bold last:border-b"
              key={area.id}
            >
              <span className="min-w-0 break-words">{area.name}</span>{" "}
              {area.dueAt ? (
                <span className="shrink-0 text-base font-normal">
                  {byText(area.dueAt, now)}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <DoneAreas item={item} now={now} onPhoto={props.onDonePhoto} />
    </section>
  );
}

/**
 * Today: the area to go to next (or the one being cleaned), the rest of the
 * list, finished areas folded away, and the scan button always in reach.
 */
export function TodayList(props: {
  readonly clock: ClockInState;
  readonly day: Day | null;
  readonly failed: Problem | null;
  readonly notice: string | null;
  readonly now: Date;
  readonly onDonePhoto?: AddPhoto;
  readonly onEnter: (stay: Stay) => void;
  readonly onRetry: () => void;
  readonly onScan: () => void;
  /** A label opened with the phone's own camera that was refused. */
  readonly problem: Problem | null;
  readonly queue?: WorkOutbox<WorkPayload> | null;
  readonly scanning: boolean;
  readonly takeFocus: boolean;
}) {
  const { day, now } = props;
  const shifts = day?.shifts ?? [];
  const stays = day?.stays ?? [];
  const total = shifts.reduce((sum, item) => sum + item.shift.areas.length, 0);
  const done = shifts.reduce((sum, item) => sum + item.done.length, 0);
  const inArea = stays.some((stay) => stay.onShift);
  const next = day && !inArea ? nextArea(day, now) : null;
  return (
    <section
      aria-labelledby="today-title"
      className="flex flex-1 flex-col gap-5"
    >
      <div className="flex items-baseline justify-between gap-3">
        <ScreenTitle id="today-title" takeFocus={props.takeFocus}>
          Today
        </ScreenTitle>
        {total > 0 ? (
          <p className="text-[1.75rem] leading-tight font-bold tracking-tight">
            {done} of {total}
            <span className="sr-only"> areas done</span>
          </p>
        ) : null}
      </div>

      {day === null && props.failed === null ? (
        <p className="text-pwa-muted text-lg" role="status">
          Loading your shifts…
        </p>
      ) : null}

      {props.failed ? (
        <div className="flex flex-col gap-3">
          <p
            className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg"
            role="alert"
          >
            {problemMessage(props.failed)}
          </p>
          <button
            className={PRIMARY_BUTTON}
            onClick={props.onRetry}
            type="button"
          >
            Try again
          </button>
        </div>
      ) : null}

      {props.scanning ? (
        <p className="text-lg font-semibold" role="status">
          Recording your visit…
        </p>
      ) : null}
      {props.problem ? (
        <p className="text-pwa-bad text-lg font-semibold" role="alert">
          {problemMessage(props.problem)}
        </p>
      ) : null}
      {props.notice ? (
        <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
          {props.notice}
        </p>
      ) : null}

      {props.queue ? <WaitingWork queue={props.queue} /> : null}

      {stays.map((stay) => (
        <StayCard
          key={stay.ref.kind === "visit" ? stay.ref.id : stay.ref.key}
          now={now}
          onEnter={props.onEnter}
          stay={stay}
        />
      ))}

      {day && shifts.length === 0 && stays.length === 0 ? (
        <div className="bg-pwa-surface flex flex-col gap-2 rounded-xl p-4">
          <p className="text-lg font-semibold" role="status">
            No shift today
          </p>
          <p className="text-pwa-muted text-base">
            If you expected one, ask your supervisor.
          </p>
        </div>
      ) : null}

      {total > 0 && done === total && !next ? (
        <p className="flex items-center gap-2 text-lg font-semibold">
          <TickIcon />
          Every area on your list is done.
        </p>
      ) : null}

      {shifts.map((item) => (
        <ShiftSection
          clock={props.clock}
          item={item}
          key={item.shift.id}
          next={next?.shiftId === item.shift.id ? next : null}
          now={now}
          onDonePhoto={props.onDonePhoto}
        />
      ))}

      <InstallHint
        afterVisits={3}
        appId="janitor"
        benefit="Open Janitor from your home screen at the start of every shift."
        title="Install Janitor"
      />

      {day ? (
        <Foot aboveTabs>
          <button
            className={`${PRIMARY_BUTTON} min-h-19 text-2xl`}
            onClick={props.onScan}
            type="button"
          >
            <ScanIcon />
            Scan the label
          </button>
        </Foot>
      ) : null}
    </section>
  );
}
