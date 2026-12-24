import type { ReactNode } from "react";
import { StopLine, StopRow } from "@/components/stop-line";
import {
  BigTime,
  Body,
  Button,
  CallTransport,
  ErrorLine,
  Foot,
  Icon,
  Middle,
  Panel,
  Source,
  Title,
  WaySwitch,
} from "@/components/ui";
import { WaitingWork } from "@/components/waiting-work";
import {
  addDays,
  clockWarning,
  dayOf,
  dayText,
  isSunday,
  plural,
  savedText,
  timeText,
} from "@/lib/clock";
import { useNow } from "@/lib/hooks";
import type { CancelledShown, RiderAnswer, ShownBus } from "@/lib/rider-answer";
import {
  answerRider,
  canCheckIn,
  cancellationOf,
  LATE_START_MINUTES,
} from "@/lib/rider-answer";
import type { Timetable, Way } from "@/lib/timetable";
import { boardingTime, tripStops } from "@/lib/timetable";
import type { Rider } from "@/lib/use-rider";
import { isRiding } from "@/lib/use-rider";
import type { Work } from "@/lib/use-work";

interface NextBusProps {
  readonly hint?: ReactNode;
  readonly onChangeStop: () => void;
  readonly onWay: (way: Way) => void;
  readonly rider: Rider;
  readonly way: Way;
  readonly work: Work;
}

function about(bus: ShownBus, way: Way): string {
  const time = timeText(boardingTime(bus, way));
  return bus.approximate && way === "work" ? `about ${time}` : time;
}

/** The next bus at my stop, and how sure that is. */
export function NextBusTab(props: NextBusProps) {
  const { onChangeStop, onWay, rider, way, work } = props;
  const now = useNow();
  const stop = rider.stop;
  if (stop === null) {
    return null;
  }
  const timetable = rider.timetable?.value ?? null;
  const answer = answerRider({
    board: rider.board,
    known: rider.known,
    now,
    otherBoard: rider.otherBoard,
    stopId: stop.id,
    timetable,
    way,
  });
  const riding = ridingJob(rider, work, now);
  const { bus } = answer;
  const routes =
    timetable?.catalogue.stops.find((item) => item.id === stop.id)
      ?.routeNumbers ?? [];
  const route = bus ?? answer.tomorrow;
  const routeText = route
    ? `Route ${route.routeNumber}`
    : routes.map((number) => `Route ${number}`).join(", ");
  const warning = clockWarning();

  if (riding) {
    return (
      <OnTheBus
        now={now}
        rider={rider}
        waiting={riding === "waiting"}
        work={work}
      />
    );
  }

  return (
    <>
      <Body>
        <WaySwitch onChange={onWay} way={way} />
        {answer.holiday ? (
          <Panel>
            <p className="text-lg leading-snug font-semibold">
              Public holiday today
            </p>
            <p>
              Holiday times run.
              {answer.notToday
                ? ` The ${timeText(answer.notToday)} bus does not.`
                : ""}
            </p>
          </Panel>
        ) : null}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 wrap-break-word">
            <Title
              sub={[
                routeText,
                way === "work" ? "to the airport" : `to ${stop.name}`,
              ]
                .filter(Boolean)
                .join(", ")}
            >
              {way === "work" ? stop.name : "From the airport"}
            </Title>
          </div>
          <div className="shrink-0">
            <Button label="Change my stop" onPress={onChangeStop}>
              Change
            </Button>
          </div>
        </div>
        {warning ? <p className="text-pwa-muted">{warning}</p> : null}
        <WaitingWork work={work} />
        {answer.source === "nothing" ? (
          <NoTimes rider={rider} />
        ) : (
          <>
            <CancelledBuses buses={answer.cancelled} />
            {answer.justCalled.map((called) => (
              <JustCalled
                bus={called}
                key={`${called.tripId}:${called.day}`}
                onPress={() => rider.checkInAt(called, way)}
              />
            ))}
            {bus ? (
              <Coming
                answer={answer}
                bus={bus}
                now={now}
                rider={rider}
                timetable={timetable}
                way={way}
              />
            ) : (
              <NoMoreToday answer={answer} now={now} rider={rider} way={way} />
            )}
            {props.hint}
          </>
        )}
      </Body>
      {bus && canCheckIn(bus, way, now) ? (
        <Foot>
          <Button look="main" onPress={() => rider.checkInAt(bus, way)}>
            {answer.justCalled.length > 0
              ? `I am on the ${timeText(boardingTime(bus, way))} bus`
              : "I am on the bus"}
          </Button>
        </Foot>
      ) : null}
    </>
  );
}

/**
 * The driver marked the rider's boarding stop: the next bus is already another one,
 * but whoever got on has only just sat down.
 */
function JustCalled({
  bus,
  onPress,
}: {
  readonly bus: ShownBus;
  readonly onPress: () => void;
}) {
  const { live } = bus;
  return (
    <Panel>
      <p className="text-lg leading-snug font-semibold">
        Route {bus.routeNumber} was at {live?.lastStopName ?? "your stop"}
        {live?.lastStopReachedAt
          ? ` at ${timeText(live.lastStopReachedAt)}`
          : ""}
      </p>
      <Button look="main" onPress={onPress}>
        I am on this bus
      </Button>
    </Panel>
  );
}

/** Above the time: somebody may be on the way to a bus that does not come. */
function CancelledBuses({
  buses,
}: {
  readonly buses: readonly CancelledShown[];
}) {
  return (
    <div className="flex flex-col gap-3 empty:hidden" role="status">
      {buses.map((bus) => (
        <Source
          key={bus.key}
          kind="warn"
          title={`The ${timeText(bus.at)} bus is cancelled`}
        >
          Route {bus.routeNumber}. {bus.reason}
        </Source>
      ))}
    </div>
  );
}

/**
 * Whether a check-in is on screen, and whether the server has it yet. Only the
 * server's own answer makes it "checked in": a job that is gone may have been
 * refused and read.
 */
function ridingJob(
  rider: Rider,
  work: Work,
  now: Date
): "waiting" | "sent" | null {
  const { checkIn } = rider;
  if (checkIn === null || !isRiding(checkIn, now)) {
    return null;
  }
  const job = work.jobs.find(
    ({ payload }) =>
      payload.type === "check-in" && payload.madeAt === checkIn.madeAt
  );
  if (job) {
    return job.status === "pending" ? "waiting" : null;
  }
  return checkIn.undoUntil === null ? null : "sent";
}

function label(bus: ShownBus, way: Way, now: Date): string {
  const name = way === "home" ? "Next bus home" : "Next bus";
  if (!bus.confirmed) {
    return `${name}, time not confirmed`;
  }
  if (boardingTime(bus, way) < now) {
    return `${name}, was planned for`;
  }
  return bus.approximate && way === "work" ? `${name}, about` : name;
}

const startsLate = (bus: ShownBus) =>
  (bus.live?.minutesLateToStart ?? 0) >= LATE_START_MINUTES;

const isSeen = (bus: ShownBus) => bus.live?.basis === "last_marked_stop";

/** Where the time comes from: a stop marked, the timetable, or a warning. */
function HowSure({
  answer,
  bus,
  now,
  rider,
}: {
  readonly answer: RiderAnswer;
  readonly bus: ShownBus;
  readonly now: Date;
  readonly rider: Rider;
}) {
  const lateStart = startsLate(bus);
  const seen = isSeen(bus);
  const from = bus.firstStopName ? ` ${bus.firstStopName}` : "";
  return (
    <>
      {bus.confirmed ? null : (
        <Source kind="warn" title="Do not rely on this time">
          Transport still has to confirm Route {bus.routeNumber}. Ask before you
          travel.
        </Source>
      )}
      {lateStart ? (
        <Source
          kind="warn"
          title={`Has not started, ${plural(bus.live?.minutesLateToStart ?? 0, "minute")} late`}
        >
          It was due to leave{from} at {timeText(bus.departsAt)}.
        </Source>
      ) : null}
      {seen ? <Seen bus={bus} /> : null}
      {lateStart || seen || !bus.confirmed ? null : (
        <Source kind="plan" title="By the timetable">
          {planText(answer, bus, rider, now)}
        </Source>
      )}
    </>
  );
}

function Coming({
  answer,
  bus,
  now,
  rider,
  timetable,
  way,
}: {
  readonly answer: RiderAnswer;
  readonly bus: ShownBus;
  readonly now: Date;
  readonly rider: Rider;
  readonly timetable: Timetable | null;
  readonly way: Way;
}) {
  const lateStart = startsLate(bus);
  const seen = isSeen(bus);
  return (
    <>
      <div>
        <h2 className="text-lg leading-snug font-semibold">
          {label(bus, way, now)}
        </h2>
        <BigTime at={boardingTime(bus, way)} unsure={!bus.confirmed} />
      </div>
      <div className="flex flex-col gap-4" role="status">
        <HowSure answer={answer} bus={bus} now={now} rider={rider} />
      </div>
      {seen && timetable && way === "work" ? (
        <StopsBetween
          bus={bus}
          stopId={rider.stop?.id ?? 0}
          timetable={timetable}
        />
      ) : null}
      {way === "home" ? (
        <p>
          You get off at {rider.stop?.name}
          {bus.mineAt
            ? `, ${bus.approximate ? "about " : ""}${timeText(bus.mineAt)}.`
            : ". The timetable has no time for that stop."}
        </p>
      ) : null}
      {answer.after.length > 0 ? (
        <p className={lateStart ? "" : "text-pwa-muted"}>
          {lateStart ? "The next bus after this one: " : "After that: "}
          {answer.after.map((item) => about(item, way)).join(", ")}
        </p>
      ) : (
        <p className="text-pwa-muted">This is the last bus today.</p>
      )}
      {lateStart || !bus.confirmed || answer.cancelled.length > 0 ? (
        <CallTransport
          look={bus.confirmed ? "secondary" : "primary"}
          phone={rider.officePhone}
        />
      ) : null}
    </>
  );
}

/** What stands behind a planned time. */
function planText(
  answer: RiderAnswer,
  bus: ShownBus,
  rider: Rider,
  now: Date
): string {
  const from = bus.firstStopName ? ` ${bus.firstStopName}` : "";
  if (answer.source === "saved") {
    const saved = rider.timetable
      ? `Saved on this phone ${savedText(rider.timetable.savedAt, now)}. `
      : "";
    const holiday =
      answer.holiday === null ? " On a public holiday other times run." : "";
    const live =
      rider.loading && rider.problem === null
        ? "Looking for the bus now."
        : "We cannot see the bus now.";
    return `${saved}${live}${holiday}`;
  }
  if (bus.live?.underWay) {
    return "The bus has started. No stop is marked yet.";
  }
  const sunday = isSunday(bus.day) ? "Sunday times. " : "";
  const dayNote = answer.holiday ? "Public holiday times. " : sunday;
  return bus.departsAt <= now
    ? `${dayNote}The bus has not started yet. It was due to leave${from} at ${timeText(bus.departsAt)}.`
    : `${dayNote}The bus has not started yet. It leaves${from} at ${timeText(bus.departsAt)}.`;
}

function delayText(minutes: number | null): string {
  if (minutes === null) {
    return "";
  }
  if (minutes === 0) {
    return "On time there. ";
  }
  return minutes > 0
    ? `${plural(minutes, "minute")} late there. `
    : `${plural(-minutes, "minute")} early there. `;
}

/** A fact a driver marked, with its delay there. No arrival time is guessed. */
function Seen({ bus }: { readonly bus: ShownBus }) {
  const { live } = bus;
  if (!live) {
    return null;
  }
  const before = live.stopsBefore;
  return (
    <Source
      kind="seen"
      title={`Passed ${live.lastStopName ?? "a stop"}${
        live.lastStopReachedAt ? ` at ${timeText(live.lastStopReachedAt)}` : ""
      }`}
    >
      {delayText(live.minutesLateAtLastStop)}
      {before === 0
        ? "Your stop is next."
        : `${plural(before, "more stop")} before yours.`}
      {live.lastStopReportedLate
        ? " This was sent late, so the bus may be further on."
        : ""}
    </Source>
  );
}

function StopsBetween({
  bus,
  stopId,
  timetable,
}: {
  readonly bus: ShownBus;
  readonly stopId: number;
  readonly timetable: Timetable;
}) {
  const stops = tripStops(timetable, bus.tripId, bus.day);
  const mine = stops.findIndex((stop) => stop.stopId === stopId);
  const last = mine - 1 - (bus.live?.stopsBefore ?? 0);
  if (last < 0) {
    return null;
  }
  return (
    <StopLine>
      {stops.slice(last, mine + 1).map((stop, index) => {
        const planned = stop.at
          ? `${stop.approximate ? "about " : ""}${timeText(stop.at)}`
          : undefined;
        const reached = bus.live?.lastStopReachedAt;
        return (
          <StopRow
            key={stop.stopId}
            name={
              stop.stopId === stopId ? `${stop.name}, your stop` : stop.name
            }
            past={index === 0}
            time={index === 0 && reached ? timeText(reached) : planned}
          />
        );
      })}
    </StopLine>
  );
}

function NoMoreToday({
  answer,
  now,
  rider,
  way,
}: {
  readonly answer: RiderAnswer;
  readonly now: Date;
  readonly rider: Rider;
  readonly way: Way;
}) {
  const { tomorrow } = answer;
  const day = dayText(tomorrow?.day ?? addDays(dayOf(now), 1));
  return (
    <>
      <div>
        <h2 className="text-lg leading-snug font-semibold">
          No more buses today
        </h2>
        {answer.lastLeft ? (
          <p>The last one was planned for {timeText(answer.lastLeft)}.</p>
        ) : null}
        {way === "home" && answer.cancelled.length > 0 ? (
          <p>Ask Transport now how you get home.</p>
        ) : null}
      </div>
      {tomorrow ? (
        <>
          <div>
            <h2 className="text-lg leading-snug font-semibold">
              First bus tomorrow
            </h2>
            <BigTime
              at={boardingTime(tomorrow, way)}
              unsure={!tomorrow.confirmed}
            />
          </div>
          <Source
            kind={tomorrow.confirmed ? "plan" : "warn"}
            title={
              tomorrow.confirmed
                ? "By the timetable"
                : "Do not rely on this time"
            }
          >
            {day}.{" "}
            {answer.holidayTomorrow
              ? "It is a public holiday, and holiday times run."
              : ""}
            {tomorrow.live || answer.holidayTomorrow
              ? ""
              : "If tomorrow is a public holiday, other times run."}
            {tomorrow.confirmed ? "" : "Transport still has to confirm it."}
          </Source>
        </>
      ) : (
        <p>There is no bus here tomorrow either.</p>
      )}
      <CallTransport phone={rider.officePhone} />
    </>
  );
}

/** Nothing from the server and nothing saved: never an empty answer. */
function NoTimes({ rider }: { readonly rider: Rider }) {
  return (
    <Middle>
      {rider.problem === null && rider.loading ? (
        <p className="text-pwa-muted text-lg" role="status">
          Looking for your bus…
        </p>
      ) : (
        <>
          <ErrorLine>The times could not be loaded</ErrorLine>
          <p>Nothing is saved on this phone yet.</p>
          <Button
            disabled={rider.loading}
            look="primary"
            onPress={rider.reload}
          >
            {rider.loading ? "Loading…" : "Try again"}
          </Button>
          <CallTransport phone={rider.officePhone} />
        </>
      )}
    </Middle>
  );
}

function OnTheBus({
  now,
  rider,
  waiting,
  work,
}: {
  readonly now: Date;
  readonly rider: Rider;
  readonly waiting: boolean;
  readonly work: Work;
}) {
  const { checkIn } = rider;
  if (checkIn === null) {
    return null;
  }
  const home = checkIn.way === "home";
  const cancelled = cancellationOf(checkIn, rider.known);
  // The server gives the time with its answer; until then both wait here.
  const undoable =
    checkIn.undoUntil === null ? waiting : now <= new Date(checkIn.undoUntil);
  return (
    <>
      <Body>
        <Middle>
          <p className="flex items-center gap-1.5 font-semibold" role="status">
            <Icon name={waiting ? "clock" : "tick"} small />
            {waiting
              ? `Saved at ${timeText(checkIn.madeAt)}, waiting to send`
              : `Checked in at ${timeText(checkIn.madeAt)}`}
          </p>
          <Title>
            Route {checkIn.routeNumber}{" "}
            {home ? `to ${rider.stop?.name ?? "your stop"}` : "to the airport"}
          </Title>
          {cancelled ? (
            <>
              <div role="alert">
                <Source kind="warn" title="Transport has cancelled this bus">
                  {cancelled.reason}
                </Source>
              </div>
              <CallTransport phone={rider.officePhone} />
            </>
          ) : null}
          {checkIn.arrivesAt && !cancelled ? (
            <Source kind="plan" title="By the timetable">
              Arrives {home ? "there" : "at the airport"} at{" "}
              {timeText(checkIn.arrivesAt)}.
            </Source>
          ) : null}
          <p className="text-pwa-muted">Keep your staff ID with you.</p>
          <WaitingWork quiet work={work} />
        </Middle>
      </Body>
      <Foot>
        <Button onPress={rider.forgetCheckIn}>Show the next bus</Button>
        {undoable ? (
          <Button onPress={rider.undoCheckIn}>I am not on this bus</Button>
        ) : null}
      </Foot>
    </>
  );
}
