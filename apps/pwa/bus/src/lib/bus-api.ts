// The Bus calls (`/api/v1/transport`, #2894). Every answer must match the
// generated schema before a screen shows it.

import type {
  CheckInInput,
  CheckInView,
  DriverRuns,
  NextBusBoard,
  RunStepInput,
  RunStepResult,
} from "@barrelsgd/api-client";
import {
  checkInViewSchema,
  driverRunsSchema,
  nextBusBoardSchema,
  runStepResultSchema,
  timetableVersionDetailSchema,
  transportAddCheckIn,
  transportAddRunStep,
  transportCatalogueSchema,
  transportGetCatalogue,
  transportGetCurrentTimetable,
  transportListMyRuns,
  transportListNextBuses,
} from "@barrelsgd/api-client";
import { noteServerTime } from "@/lib/clock";
import type { Outcome } from "@/lib/problems";
import { failed, invalidResponse } from "@/lib/problems";
import type { BusSession } from "@/lib/session";
import type { Timetable } from "@/lib/timetable";

const REQUEST_TIMEOUT_MS = 15_000;

const signal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);

interface Schema<T> {
  safeParse: (
    data: unknown
  ) => { success: true; data: T } | { success: false; data?: undefined };
}

async function ask<T>(
  session: BusSession,
  schema: Schema<T>,
  run: () => Promise<{ data: unknown }>
): Promise<T> {
  const { data } = await session.call(run);
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw invalidResponse();
  }
  return parsed.data;
}

async function attempt<T>(
  area: string,
  run: () => Promise<T>
): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return failed(error, area);
  }
}

export function loadMyRuns(session: BusSession): Promise<Outcome<DriverRuns>> {
  return attempt("bus-runs", () =>
    ask(session, driverRunsSchema, () =>
      transportListMyRuns({ signal: signal() })
    )
  );
}

export function sendRunStep(
  session: BusSession,
  body: RunStepInput,
  idempotencyKey: string
): Promise<Outcome<RunStepResult>> {
  return attempt("bus-run-step", () =>
    ask(session, runStepResultSchema, () =>
      transportAddRunStep({
        body,
        headers: { "Idempotency-Key": idempotencyKey },
        signal: signal(),
      })
    )
  );
}

export function loadNextBuses(
  session: BusSession,
  stopId: number
): Promise<Outcome<NextBusBoard>> {
  return attempt("bus-next", async () => {
    const board = await ask(session, nextBusBoardSchema, () =>
      transportListNextBuses({ path: { stop_id: stopId }, signal: signal() })
    );
    noteServerTime(board.checkedAt);
    return board;
  });
}

export function sendCheckIn(
  session: BusSession,
  body: CheckInInput
): Promise<Outcome<CheckInView>> {
  return attempt("bus-check-in", () =>
    ask(session, checkInViewSchema, () =>
      transportAddCheckIn({ body, signal: signal() })
    )
  );
}

export function loadTimetable(
  session: BusSession
): Promise<Outcome<Timetable>> {
  return attempt("bus-timetable", async () => {
    const [catalogue, detail] = await Promise.all([
      ask(session, transportCatalogueSchema, () =>
        transportGetCatalogue({ signal: signal() })
      ),
      ask(session, timetableVersionDetailSchema, () =>
        transportGetCurrentTimetable({ signal: signal() })
      ),
    ]);
    return { catalogue, detail };
  });
}

/** Any stop number: the API checks the permission before it looks for the stop. */
const PROBE_STOP_ID = 1;

/**
 * Whether this person may ride. The API has no field for it, so a next-bus
 * question is asked: refused means no, a bus or an unknown stop means yes.
 */
export async function mayRide(session: BusSession): Promise<Outcome<boolean>> {
  const outcome = await loadNextBuses(session, PROBE_STOP_ID);
  if (outcome.ok || outcome.problem.kind === "not-found") {
    return { ok: true, value: true };
  }
  return outcome.problem.kind === "forbidden"
    ? { ok: true, value: false }
    : outcome;
}
