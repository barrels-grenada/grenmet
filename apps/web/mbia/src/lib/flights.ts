/**
 * Flight information model. Rows come only from the API: the site shows no
 * flight that a provider did not send, not even as an example.
 */

export const AIRPORTS = {
  GND: {
    code: "GND",
    icao: "TGPY",
    name: "Maurice Bishop International Airport",
    shortName: "MBIA",
  },
  CRU: {
    code: "CRU",
    icao: "TGPZ",
    name: "Herbert A. Blaize Airport",
    shortName: "Carriacou",
  },
} as const;

export type AirportCode = keyof typeof AIRPORTS;

export type Board = "arrivals" | "departures";

export type FlightStatus =
  | "scheduled"
  | "on-time"
  | "boarding"
  | "departed"
  | "landed"
  | "delayed"
  | "cancelled";

export interface Flight {
  airline: string;
  airport: AirportCode;
  board: Board;
  /** The other end of the route (origin for arrivals, destination for departures). */
  city: string;
  cityCode: string;
  flightNumber: string;
  /** Scheduled local time, 24h "HH:mm". */
  scheduled: string;
  /** Live rows only: epoch ms used to list newest first (rows span two days). */
  sortKey?: number;
  status: FlightStatus;
}

/** Recent movements from the API (OpenSky Network). */
export interface FlightData {
  /** ISO time the provider data was cached. */
  fetchedAt?: string;
  flights: Flight[];
}

export const STATUS_LABELS: Record<FlightStatus, string> = {
  scheduled: "Scheduled",
  "on-time": "On time",
  boarding: "Boarding",
  departed: "Departed",
  landed: "Landed",
  delayed: "Delayed",
  cancelled: "Cancelled",
};

export function flightsFor(
  flights: Flight[],
  airport: AirportCode,
  board: Board
): Flight[] {
  return flights
    .filter((f) => f.airport === airport && f.board === board)
    .sort((a, b) =>
      a.sortKey !== undefined && b.sortKey !== undefined
        ? b.sortKey - a.sortKey
        : a.scheduled.localeCompare(b.scheduled)
    );
}

export function isBoard(value: string | undefined): value is Board {
  return value === "arrivals" || value === "departures";
}

export function isAirportCode(value: string | undefined): value is AirportCode {
  return value === "GND" || value === "CRU";
}
