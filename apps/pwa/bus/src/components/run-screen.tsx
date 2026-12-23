import type { RunStopView, RunView } from "@barrelsgd/api-client";
import { Sheet } from "@barrelsgd/pwa-kit/components/sheet";
import { useEffect, useRef, useState } from "react";
import { toOrFrom } from "@/components/driver-today";
import { EndedEarly } from "@/components/run-notices";
import { StopHere, StopLine, StopRow } from "@/components/stop-line";
import {
  BackButton,
  BigTime,
  Body,
  Button,
  CallTransport,
  Foot,
  Middle,
  Recorded,
  StepButton,
  Title,
} from "@/components/ui";
import { WaitingWork } from "@/components/waiting-work";
import { minutesBetween, plural, timeText } from "@/lib/clock";
import { useNow, useOnline } from "@/lib/hooks";
import {
  earlyWait,
  lastMarked,
  nextRun,
  stageOf,
  stopsAhead,
} from "@/lib/run-state";
import { shiftText } from "@/lib/timetable";
import type { Driver } from "@/lib/use-driver";
import type { Work } from "@/lib/use-work";

/** A second press this soon is a double tap, not the next stop. */
const DOUBLE_TAP_MS = 1500;
/** How long the last mark is repeated above the button. */
const RECORDED_MINUTES = 1;
const STOPS_BEFORE_START = 4;

function plannedText(stop: RunStopView): string | undefined {
  if (stop.scheduledAt === null) {
    return;
  }
  const time = timeText(stop.scheduledAt);
  return stop.timepoint ? time : `about ${time}`;
}

interface RunScreenProps {
  readonly driver: Driver;
  readonly onBack: () => void;
  readonly run: RunView;
  readonly work: Work;
}

/** One run from start to end. One button, always in the same place. */
export function RunScreen({ driver, onBack, run, work }: RunScreenProps) {
  const pressedAt = useRef(Number.NEGATIVE_INFINITY);
  const stage = stageOf(run);

  function mark(step: "start" | "stop" | "end", sequence?: number) {
    const at = performance.now();
    if (at - pressedAt.current < DOUBLE_TAP_MS) {
      return;
    }
    pressedAt.current = at;
    driver.mark(run, step, sequence);
  }

  if (stage === "before-start") {
    return (
      <BeforeStart
        driver={driver}
        onBack={onBack}
        onStart={() => mark("start")}
        run={run}
        work={work}
      />
    );
  }
  if (stage === "ended") {
    return stopsAhead(run).length > 0 ? (
      <EndedEarly officePhone={driver.officePhone} onDone={onBack} run={run} />
    ) : (
      <Ended driver={driver} onBack={onBack} run={run} work={work} />
    );
  }
  return (
    <UnderWay
      onBack={onBack}
      onEnd={() => mark("end")}
      onStop={(stop) => mark("stop", stop.sequence)}
      run={run}
      work={work}
    />
  );
}

function BeforeStart({
  driver,
  onBack,
  onStart,
  run,
  work,
}: RunScreenProps & { readonly onStart: () => void }) {
  const first = nextRun(driver.runs);
  const notFirst =
    first !== null &&
    (first.tripId !== run.tripId || first.serviceDate !== run.serviceDate);
  const more = run.stops.length - STOPS_BEFORE_START;
  // One stop too many is shown rather than called "1 more".
  const shown = more > 1 ? run.stops.slice(0, STOPS_BEFORE_START) : run.stops;
  return (
    <>
      <Body>
        <BackButton onPress={onBack} />
        <div>
          <Title>
            Route {run.routeNumber}, {run.routeName}
          </Title>
          <p>
            {toOrFrom(run)}
            {run.shiftName ? `, ${shiftText(run.shiftName)}` : ""}
          </p>
        </div>
        <BigTime at={new Date(run.departsAt)} />
        <p>
          {run.busLabel ? `${run.busLabel}. ` : ""}
          {plural(run.stops.length, "stop")}.
          {run.arrivesAt ? ` Arrive by ${timeText(run.arrivesAt)}.` : ""}
        </p>
        {run.timetableStatus === "awaiting_confirmation" ? (
          <p className="font-semibold">
            Transport still has to confirm this time.
          </p>
        ) : null}
        <WaitingWork work={work} />
        <StopLine>
          {shown.map((stop) => (
            <StopRow
              key={stop.sequence}
              name={stop.stopName}
              time={plannedText(stop)}
            />
          ))}
          {more > 1 ? <StopRow name={`and ${more} more`} /> : null}
        </StopLine>
      </Body>
      <Foot last>
        {notFirst ? (
          <p className="font-semibold">
            Your {timeText(first.departsAt)} run comes first.
          </p>
        ) : null}
        <StepButton
          detail={`Route ${run.routeNumber}, ${timeText(run.departsAt)}`}
          onPress={onStart}
        >
          Start this run
        </StepButton>
      </Foot>
    </>
  );
}

function Progress({ run }: { readonly run: RunView }) {
  const last = lastMarked(run)?.sequence ?? 0;
  const next = stopsAhead(run)[0]?.sequence;
  return (
    <div
      aria-hidden="true"
      className="grid auto-cols-fr grid-flow-col gap-[5px]"
    >
      {run.stops.map((stop) => {
        const look = stop.sequence <= last ? "bg-pwa-text" : "bg-pwa-rule";
        return (
          <span
            className={`h-2 rounded ${stop.sequence === next ? "bg-pwa-accent" : look}`}
            key={stop.sequence}
          />
        );
      })}
    </div>
  );
}

function UnderWay({
  onBack,
  onEnd,
  onStop,
  run,
  work,
}: {
  readonly onBack: () => void;
  readonly onEnd: () => void;
  readonly onStop: (stop: RunStopView) => void;
  readonly run: RunView;
  readonly work: Work;
}) {
  const now = useNow();
  const online = useOnline();
  const [sheet, setSheet] = useState<"later" | "end" | null>(null);
  const [goneOn, setGoneOn] = useState<number | null>(null);
  const last = lastMarked(run);
  const ahead = stopsAhead(run);
  const next = ahead[0];
  const early = earlyWait(run, now);
  const wait = early && early.stop.sequence !== goneOn ? early : null;
  const count = run.stops.length;
  const position = next ? run.stops.indexOf(next) + 1 : count;
  const lastText =
    last?.reachedAt && minutesBetween(last.reachedAt, now) <= RECORDED_MINUTES
      ? `${last.stopName}, ${timeText(last.reachedAt)}`
      : null;
  const recorded = lastText ? <Recorded text={lastText} /> : null;
  // With signal a mark is on its way for a moment only; that is no news.
  const waits = (
    <WaitingWork quiet={online && work.jobs.length < 2} work={work} />
  );
  // A refusal has to be read before driving on, so it comes first.
  const refused =
    work.expired.length > 0 ||
    work.jobs.some((job) => job.status === "rejected");
  const heading = (
    <div className="flex items-center justify-between gap-3">
      <BackButton onPress={onBack} />
      <p className="text-pwa-muted">
        {next
          ? `Stop ${wait ? position - 1 : position} of ${count}`
          : `All ${count} stops`}
      </p>
    </div>
  );

  if (!next) {
    return (
      <>
        <Body>
          {heading}
          <Middle>
            <Title>You are at {last?.stopName ?? "the last stop"}</Title>
            <p>
              {last?.reachedAt
                ? `Last stop marked at ${timeText(last.reachedAt)}. `
                : ""}
              Everybody off the bus?
            </p>
            {waits}
          </Middle>
        </Body>
        <Foot last>
          {recorded}
          <StepButton onPress={onEnd}>End run</StepButton>
        </Foot>
      </>
    );
  }

  return (
    <>
      <Body>
        {heading}
        {refused ? waits : null}
        <WhereNow ahead={ahead} last={last} next={next} wait={wait} />
        {refused ? null : waits}
        <button
          className="text-pwa-muted focus-visible:outline-pwa-accent mt-auto min-h-12 self-start rounded-lg text-left font-semibold underline underline-offset-4 focus-visible:outline-3"
          onClick={() => setSheet("end")}
          type="button"
        >
          The bus cannot go on
        </button>
      </Body>
      <Foot last>
        {recorded}
        <Progress run={run} />
        {wait ? (
          <Button onPress={() => setGoneOn(wait.stop.sequence)}>
            Go on to {next.stopName} now
          </Button>
        ) : (
          <>
            <StepButton detail={next.stopName} onPress={() => onStop(next)}>
              At this stop
            </StepButton>
            {ahead.length > 1 ? (
              <Button onPress={() => setSheet("later")}>
                I am at a later stop
              </Button>
            ) : null}
          </>
        )}
      </Foot>
      <LaterStopSheet
        ahead={ahead}
        onClose={() => setSheet(null)}
        onStop={onStop}
        open={sheet === "later"}
      />
      <EndHereSheet
        left={ahead.length}
        onClose={() => setSheet(null)}
        onEnd={onEnd}
        open={sheet === "end"}
      />
    </>
  );
}

/** The last stop marked, the stop that matters now, and the two after it. */
function WhereNow({
  ahead,
  last,
  next,
  wait,
}: {
  readonly ahead: readonly RunStopView[];
  readonly last: RunStopView | null;
  readonly next: RunStopView;
  readonly wait: ReturnType<typeof earlyWait>;
}) {
  const place = last ? "Next stop" : "First stop";
  return (
    <StopLine>
      {last?.reachedAt && !wait ? (
        <StopRow name={last.stopName} past time={timeText(last.reachedAt)} />
      ) : null}
      {wait ? (
        <StopHere
          detail={`${plural(wait.minutesEarly, "minute")} early`}
          label={`You are at ${wait.stop.stopName}`}
          name={`Wait until ${timeText(wait.until)}`}
        >
          <p className="mt-1.5">Somebody may still be walking to the stop.</p>
        </StopHere>
      ) : (
        <StopHere
          detail={plannedText(next)}
          label={ahead.length === 1 ? "Last stop" : place}
          name={next.stopName}
        />
      )}
      {(wait ? ahead.slice(0, 2) : ahead.slice(1, 3)).map((stop) => (
        <StopRow
          key={stop.sequence}
          name={stop.stopName}
          time={plannedText(stop)}
        />
      ))}
    </StopLine>
  );
}

/** When nobody waits the bus drives on; one press here puts the place right. */
function LaterStopSheet({
  ahead,
  onClose,
  onStop,
  open,
}: {
  readonly ahead: readonly RunStopView[];
  readonly onClose: () => void;
  readonly onStop: (stop: RunStopView) => void;
  readonly open: boolean;
}) {
  return (
    <Sheet onClose={onClose} open={open} title="Where are you now?">
      <p className="text-pwa-muted -mt-3">
        Stops you drove past stay without a time.
      </p>
      <div className="flex max-h-[50dvh] flex-col gap-2.5 overflow-y-auto p-1">
        {ahead.slice(1).map((stop) => (
          <Button
            key={stop.sequence}
            onPress={() => {
              onClose();
              onStop(stop);
            }}
          >
            {[stop.stopName, plannedText(stop)].filter(Boolean).join(", ")}
          </Button>
        ))}
      </div>
      <Button look="primary" onPress={onClose}>
        Back to {ahead[0]?.stopName}
      </Button>
    </Sheet>
  );
}

/** Asks once, because an ended run cannot be opened again from the app yet. */
function EndHereSheet({
  left,
  onClose,
  onEnd,
  open,
}: {
  readonly left: number;
  readonly onClose: () => void;
  readonly onEnd: () => void;
  readonly open: boolean;
}) {
  return (
    <Sheet onClose={onClose} open={open} title="End this run here?">
      <p>
        {plural(left, "stop is", "stops are")} not marked. Riders will no longer
        see this bus, and the run cannot be opened again here.
      </p>
      <Button
        onPress={() => {
          onClose();
          onEnd();
        }}
      >
        End the run here
      </Button>
      <Button look="primary" onPress={onClose}>
        Go on driving
      </Button>
    </Sheet>
  );
}

function Ended({ driver, onBack, run, work }: RunScreenProps) {
  const next = nextRun(driver.runs);
  return (
    <>
      <Body>
        <BackButton onPress={onBack} />
        <Middle>
          <Title>
            {run.endedAt
              ? `Run ended at ${timeText(run.endedAt)}`
              : "Run ended"}
          </Title>
          <p>
            {next
              ? `Your next run is Route ${next.routeNumber}, ${toOrFrom(next).toLowerCase()}, at ${timeText(next.departsAt)}.`
              : "That was your last run today."}
          </p>
          <WaitingWork work={work} />
        </Middle>
      </Body>
      <Foot last>
        <Button look="primary" onPress={onBack}>
          Show today's runs
        </Button>
      </Foot>
    </>
  );
}

/** The run was open and is not in the driver's list any more. */
export function RunGone({
  officePhone,
  onBack,
}: {
  readonly officePhone: string | null;
  readonly onBack: () => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <>
      <Body>
        <BackButton onPress={onBack} />
        <Middle>
          <Title ref={title}>This run is not yours any more</Title>
          <p>Transport took it off your list. Ask before you drive on.</p>
        </Middle>
      </Body>
      <Foot last>
        <CallTransport look="primary" phone={officePhone} />
        <Button onPress={onBack}>Show today's runs</Button>
      </Foot>
    </>
  );
}
