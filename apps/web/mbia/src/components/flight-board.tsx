"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import { PlaneLanding, PlaneTakeoff } from "lucide-react";
import { useState } from "react";
import type {
  AirportCode,
  Board,
  Flight,
  FlightSource,
  FlightStatus,
} from "@/lib/flights";
import { AIRPORTS, flightsFor, STATUS_LABELS } from "@/lib/flights";

/** The word always shows; the colour only repeats it. */
const STATUS_STYLES: Record<FlightStatus, string> = {
  scheduled: "text-white",
  "on-time": "text-gaa-board-ontime",
  boarding: "text-gaa-board-ontime",
  departed: "text-white/75",
  landed: "text-white/75",
  delayed: "text-gaa-board-delayed",
  cancelled: "text-gaa-board-cancelled",
};

function BoardToggle({
  board,
  onChange,
}: {
  board: Board;
  onChange: (board: Board) => void;
}) {
  return (
    <fieldset className="grid grid-cols-2 overflow-hidden rounded-[10px] border-2 border-white">
      <legend className="sr-only">Arrivals or departures</legend>
      {(
        [
          ["arrivals", "Arrivals", PlaneLanding],
          ["departures", "Departures", PlaneTakeoff],
        ] as const
      ).map(([value, label, Icon]) => (
        <button
          aria-pressed={board === value}
          className={cn(
            "flex min-h-12 cursor-pointer items-center gap-2 px-4 pt-0.5 font-extrabold focus-visible:-outline-offset-4",
            board === value ? "text-gaa-ink bg-white" : "hover:bg-white/15"
          )}
          key={value}
          onClick={() => onChange(value)}
          type="button"
        >
          <Icon aria-hidden="true" className="size-5" />
          {label}
        </button>
      ))}
    </fieldset>
  );
}

function AirportToggle({
  airport,
  onChange,
}: {
  airport: AirportCode;
  onChange: (airport: AirportCode) => void;
}) {
  return (
    <fieldset className="flex flex-wrap gap-2">
      <legend className="sr-only">Airport</legend>
      {(Object.keys(AIRPORTS) as AirportCode[]).map((code) => (
        <button
          aria-pressed={airport === code}
          className={cn(
            "inline-flex min-h-11 cursor-pointer items-center rounded-lg px-3.5 pt-0.5 font-bold",
            airport === code
              ? "bg-gaa-yellow text-gaa-ink"
              : "bg-white/10 hover:bg-white/20"
          )}
          key={code}
          onClick={() => onChange(code)}
          type="button"
        >
          {AIRPORTS[code].shortName} {code}
        </button>
      ))}
    </fieldset>
  );
}

const updatedFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  hour: "2-digit",
  hour12: false,
  minute: "2-digit",
  month: "short",
  timeZone: "America/Grenada",
});

function SourceBanner({
  fetchedAt,
  source,
}: {
  fetchedAt?: string;
  source: FlightSource;
}) {
  if (source === "sample") {
    return (
      <p className="border-b border-white/20 px-5 py-3 sm:px-6">
        <strong aria-hidden="true" className="text-gaa-yellow font-semibold">
          Sample schedule, not live flights.
        </strong>{" "}
        Times and statuses are sample data. Confirm your flight with your
        airline.
      </p>
    );
  }
  const updated = fetchedAt
    ? ` Updated ${updatedFormat.format(new Date(fetchedAt))} (Grenada time).`
    : "";
  return (
    <p className="border-b border-white/20 px-5 py-3 sm:px-6">
      Recent movements at Maurice Bishop International from OpenSky Network
      (research data). This is not a live board or a schedule: it lists aircraft
      seen on the previous day or earlier, with the time they were seen.
      {updated} Confirm your flight with your airline.
    </p>
  );
}

export function FlightBoard({
  fetchedAt,
  source = "sample",
  flights,
  initialAirport = "GND",
  initialBoard = "arrivals",
  compact = false,
}: {
  flights: Flight[];
  initialAirport?: AirportCode;
  initialBoard?: Board;
  /** Homepage preview: fewer rows, no airport toggle. */
  compact?: boolean;
  fetchedAt?: string;
  source?: FlightSource;
}) {
  const [board, setBoard] = useState<Board>(initialBoard);
  const [airport, setAirport] = useState<AirportCode>(initialAirport);
  const rows = flightsFor(flights, airport, board);
  const visible = compact ? rows.slice(0, 5) : rows;
  const routeLabel = board === "arrivals" ? "From" : "To";

  return (
    <>
      {source === "sample" ? (
        <p
          className="bg-gaa-yellow text-gaa-ink mb-3 rounded-[10px] px-5 pt-3 pb-2.5 font-extrabold"
          data-testid="sample-board-caption"
        >
          Sample board, not live flights. Do not plan travel from these times.
        </p>
      ) : null}
      <section
        aria-label={`${AIRPORTS[airport].name} ${board}`}
        className="on-dark bg-gaa-tar overflow-hidden rounded-[14px] text-white"
      >
        <SourceBanner fetchedAt={fetchedAt} source={source} />
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-4 sm:px-6">
          <BoardToggle board={board} onChange={setBoard} />
          {compact ? null : (
            <AirportToggle airport={airport} onChange={setAirport} />
          )}
        </div>
        {/* Scrolls sideways inside its own box if a row is ever wider than the phone. */}
        <div className="overflow-x-auto" data-testid="flight-table-scroll">
          <table className="w-full text-left">
            <thead>
              <tr className="border-t border-white/20 text-sm text-white/75">
                <th className="px-4 py-3 font-medium sm:px-6" scope="col">
                  Time
                </th>
                <th className="px-2 py-3 font-medium sm:px-3" scope="col">
                  Flight
                </th>
                <th className="px-2 py-3 font-medium sm:px-3" scope="col">
                  {routeLabel}
                </th>
                <th
                  className="hidden px-3 py-3 font-medium md:table-cell"
                  scope="col"
                >
                  Airline
                </th>
                <th
                  className="hidden px-5 py-3 text-right font-medium sm:table-cell sm:px-6"
                  scope="col"
                >
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((flight) => (
                <tr
                  className="border-t border-white/20 transition-colors hover:bg-white/5"
                  key={`${flight.flightNumber}-${flight.board}-${flight.scheduled}`}
                >
                  <td className="tabular px-4 py-4 text-xl leading-none font-black tracking-[-0.02em] whitespace-nowrap min-[390px]:text-2xl sm:px-6">
                    {flight.scheduled}
                  </td>
                  <td className="tabular px-2 py-3.5 font-bold sm:px-3">
                    {flight.flightNumber}
                    {/* Phones: status sits under the flight number so it is never clipped. */}
                    <span
                      className={cn(
                        "block w-fit font-bold sm:hidden",
                        STATUS_STYLES[flight.status]
                      )}
                      data-testid="status-inline"
                    >
                      {STATUS_LABELS[flight.status]}
                    </span>
                  </td>
                  <td className="px-2 py-3.5 sm:px-3">
                    <span className="font-bold wrap-anywhere">
                      {flight.city}
                    </span>{" "}
                    <span className="text-sm text-white/75">
                      {flight.cityCode}
                    </span>
                  </td>
                  <td className="hidden px-3 py-3.5 text-white/85 md:table-cell">
                    {flight.airline}
                  </td>
                  <td className="hidden px-5 py-3.5 text-right sm:table-cell sm:px-6">
                    <span
                      className={cn("font-bold", STATUS_STYLES[flight.status])}
                    >
                      {STATUS_LABELS[flight.status]}
                    </span>
                  </td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr className="border-t border-white/20">
                  <td
                    className="px-5 py-8 text-center text-white/85"
                    colSpan={5}
                  >
                    {source === "sample"
                      ? `No ${board} listed for ${AIRPORTS[airport].shortName} today.`
                      : `No recent ${board} available for ${AIRPORTS[airport].shortName}.`}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
