import { useId, useMemo, useState } from "react";
import {
  Body,
  Button,
  CallTransport,
  ErrorLine,
  Foot,
  Middle,
  Title,
} from "@/components/ui";
import type { MyStop } from "@/lib/phone-store";
import type { Timetable } from "@/lib/timetable";
import { directionOf } from "@/lib/timetable";
import type { Rider } from "@/lib/use-rider";

type Choice = Pick<MyStop, "id" | "name">;

const MARKS = /\p{Diacritic}/gu;

function plain(text: string): string {
  return text.normalize("NFD").replace(MARKS, "").toLowerCase();
}

/**
 * The stops people can choose, under the routes that take them to work. My stop is
 * saved for the way to the airport, and the API refuses a stop without such a bus.
 */
export function stopsByRoute({ catalogue, detail }: Timetable, search: string) {
  const wanted = plain(search.trim());
  const callsAt = (routeId: number) =>
    new Set(
      detail.trips
        .filter(
          (trip) =>
            trip.routeId === routeId && trip.direction === directionOf("work")
        )
        .flatMap((trip) => trip.stops.map((stop) => stop.stopId))
    );
  return catalogue.routes
    .filter((route) => route.active)
    .map((route) => {
      const served = callsAt(route.id);
      return {
        route,
        stops: catalogue.stops.filter(
          (stop) =>
            stop.active &&
            served.has(stop.id) &&
            plain(`${stop.name} ${stop.landmark ?? ""}`).includes(wanted)
        ),
      };
    })
    .filter((group) => group.stops.length > 0);
}

/** Asked once and remembered, so every later opening starts at the answer. */
export function StopPicker({
  onCancel,
  onChoose,
  rider,
}: {
  readonly onCancel?: () => void;
  readonly onChoose: (stop: Choice) => void;
  readonly rider: Rider;
}) {
  const searchId = useId();
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Choice | null>(rider.stop);
  const timetable = rider.timetable?.value;
  const groups = useMemo(
    () => (timetable ? stopsByRoute(timetable, search) : []),
    [timetable, search]
  );
  // A stop saved earlier may have lost its bus to work since.
  const offered = useMemo(
    () =>
      timetable && picked
        ? stopsByRoute(timetable, "").some(({ stops }) =>
            stops.some((stop) => stop.id === picked.id)
          )
        : false,
    [timetable, picked]
  );

  if (!timetable) {
    return (
      <Body>
        <Title>Where do you get on?</Title>
        <Middle>
          {rider.timetableProblem === null ? (
            <p className="text-pwa-muted text-lg" role="status">
              Loading the stops…
            </p>
          ) : (
            <>
              <ErrorLine>
                {rider.timetableProblem.kind === "not-found"
                  ? "No timetable is published yet"
                  : "The stops could not be loaded"}
              </ErrorLine>
              <Button look="primary" onPress={rider.reload}>
                Try again
              </Button>
              <CallTransport phone={rider.officePhone} />
            </>
          )}
        </Middle>
      </Body>
    );
  }

  return (
    <>
      <Body>
        <Title sub="You choose once. Change it any time.">
          Where do you get on?
        </Title>
        <div className="flex flex-col gap-1.5">
          <label className="font-semibold" htmlFor={searchId}>
            Find your stop
          </label>
          <input
            autoComplete="off"
            className="border-pwa-muted bg-pwa-background focus-visible:outline-pwa-accent min-h-14 w-full rounded-xl border-2 px-3.5 text-lg font-semibold focus-visible:outline-3 focus-visible:outline-offset-2"
            enterKeyHint="search"
            id={searchId}
            onChange={(event) => setSearch(event.target.value)}
            type="search"
            value={search}
          />
        </div>
        <p className="sr-only" role="status">
          {groups.reduce((sum, group) => sum + group.stops.length, 0)} stops
          found
        </p>
        {groups.length === 0 ? (
          <p>
            No stop has that name. Try fewer letters, or ask Transport which
            stop is yours.
          </p>
        ) : null}
        {groups.map(({ route, stops }) => (
          <fieldset className="min-w-0" key={route.id}>
            <legend className="text-lg font-semibold">
              Route {route.number}, {route.name}
            </legend>
            <ul className="divide-pwa-rule border-pwa-rule mt-1.5 divide-y border-y">
              {stops.map((stop) => (
                <li key={stop.id}>
                  <label className="flex min-h-15 cursor-pointer items-center gap-3 py-2">
                    <input
                      checked={picked?.id === stop.id}
                      className="border-pwa-muted checked:border-pwa-accent focus-visible:outline-pwa-accent size-6.5 shrink-0 appearance-none rounded-full border-2 checked:border-8 focus-visible:outline-3 focus-visible:outline-offset-2"
                      name={`stop-${route.id}`}
                      onChange={() =>
                        setPicked({ id: stop.id, name: stop.name })
                      }
                      type="radio"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-lg leading-snug font-bold wrap-break-word">
                        {stop.name}
                      </span>
                      {stop.landmark ? (
                        <span className="text-pwa-muted block">
                          {stop.landmark}
                        </span>
                      ) : null}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        ))}
      </Body>
      {offered || onCancel ? (
        <Foot last={!onCancel}>
          {picked && offered ? (
            <Button look="primary" onPress={() => onChoose(picked)}>
              Use {picked.name}
            </Button>
          ) : null}
          {onCancel ? <Button onPress={onCancel}>Back</Button> : null}
        </Foot>
      ) : null}
    </>
  );
}
