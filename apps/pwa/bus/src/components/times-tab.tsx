import { useId, useState } from "react";
import {
  Body,
  Button,
  CallTransport,
  ErrorLine,
  Icon,
  Middle,
  Title,
  WaySwitch,
} from "@/components/ui";
import { dayText, savedText, timeNow, timeText } from "@/lib/clock";
import type { Way } from "@/lib/timetable";
import {
  boardingTime,
  dayGroups,
  plannedBuses,
  shiftText,
} from "@/lib/timetable";
import type { Rider } from "@/lib/use-rider";

/** All planned times at my stop, with the shift each bus serves. */
export function TimesTab({
  onWay,
  rider,
  way,
}: {
  readonly onWay: (way: Way) => void;
  readonly rider: Rider;
  readonly way: Way;
}) {
  const dayId = useId();
  const [group, setGroup] = useState(0);
  const { stop, timetable } = rider;
  if (stop === null) {
    return null;
  }
  if (timetable === null) {
    return (
      <Body>
        <Title>Times</Title>
        <Middle>
          {rider.timetableProblem ? (
            <>
              <ErrorLine>
                {rider.timetableProblem.kind === "not-found"
                  ? "No timetable is published yet"
                  : "The times could not be loaded"}
              </ErrorLine>
              <Button look="primary" onPress={rider.reload}>
                Try again
              </Button>
              <CallTransport phone={rider.officePhone} />
            </>
          ) : (
            <p className="text-pwa-muted text-lg" role="status">
              Loading the times…
            </p>
          )}
        </Middle>
      </Body>
    );
  }
  const groups = dayGroups(timetable.value.catalogue);
  const chosen = groups[group] ?? groups[0];
  const buses = chosen
    ? plannedBuses(timetable.value, stop.id, way, chosen.day, chosen.holiday)
    : [];
  const from = timetable.value.detail.version.effectiveDate;
  return (
    <Body>
      <WaySwitch onChange={onWay} way={way} />
      <Title sub={way === "work" ? "To the airport" : `To ${stop.name}`}>
        {way === "work" ? stop.name : "From the airport"}
      </Title>
      <div className="flex flex-col gap-1.5">
        <label className="font-semibold" htmlFor={dayId}>
          Day
        </label>
        <div className="relative">
          <select
            className="border-pwa-muted bg-pwa-background focus-visible:outline-pwa-accent min-h-14 w-full appearance-none rounded-xl border-2 pr-12 pl-3.5 text-lg font-semibold focus-visible:outline-3 focus-visible:outline-offset-2"
            id={dayId}
            onChange={(event) => setGroup(Number(event.target.value))}
            value={group}
          >
            {groups.map((item, index) => (
              <option key={item.label} value={index}>
                {item.label}
              </option>
            ))}
          </select>
          <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center">
            <Icon name="down" />
          </span>
        </div>
      </div>
      {buses.length === 0 ? (
        <p>No bus is planned on these days.</p>
      ) : (
        <ul className="divide-pwa-rule border-pwa-rule divide-y border-y">
          {buses.map((bus) => (
            <li
              className="flex min-h-14 items-start gap-3 py-3"
              key={bus.tripId}
            >
              <span className="w-24 shrink-0 text-lg leading-snug font-bold">
                {bus.approximate && way === "work" ? "about " : ""}
                {timeText(boardingTime(bus, way))}
                {bus.confirmed ? "" : "?"}
              </span>
              <span className="min-w-0 flex-1 wrap-break-word">
                Route {bus.routeNumber}
                {bus.shiftName ? `, ${shiftText(bus.shiftName)}` : ""}
                {bus.confirmed ? null : (
                  <span className="text-pwa-bad block font-semibold">
                    Not confirmed. Ask before you travel.
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-pwa-muted">
        {from ? `Times from ${dayText(from)} ${from.slice(0, 4)}. ` : ""}
        Saved {savedText(timetable.savedAt, timeNow())}.
      </p>
    </Body>
  );
}
