// The Bus calls (`/api/v1/transport`, #2894). Every answer must match the
// generated schema before a screen shows it.

import type {
  CheckInInput,
  CheckInUndoInput,
  CheckInUndoView,
  CheckInView,
  DriverRuns,
  MyAccess,
  NextBusBoard,
  RunStepInput,
  RunStepResult,
  SavedStop,
  TransportDirection,
} from "@barrelsgd/api-client";
import {
  checkInUndoViewSchema,
  checkInViewSchema,
  driverRunsSchema,
  myAccessSchema,
  nextBusBoardSchema,
  runStepResultSchema,
  savedStopSchema,
  timetableVersionDetailSchema,
  transportAddCheckIn,
  transportAddRunStep,
  transportCatalogueSchema,
  transportGetCatalogue,
  transportGetCurrentTimetable,
  transportGetMyAccess,
  transportGetSavedStop,
  transportListMyRuns,
  transportListNextBuses,
  transportSetCheckInOff,
  transportSetSavedStop,
} from "@barrelsgd/api-client";
import type { SessionCaller } from "@barrelsgd/pwa-kit/lib/owner-call";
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
  session: SessionCaller,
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
  return attempt("bus-runs", async () => {
    const runs = await ask(session, driverRunsSchema, () =>
      transportListMyRuns({ signal: signal() })
    );
    noteServerTime(runs.checkedAt);
    return runs;
  });
}

export function sendRunStep(
  session: SessionCaller,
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
  stopId: number,
  direction: TransportDirection
): Promise<Outcome<NextBusBoard>> {
  return attempt("bus-next", async () => {
    const board = await ask(session, nextBusBoardSchema, () =>
      transportListNextBuses({
        path: { stop_id: stopId },
        query: { direction },
        signal: signal(),
      })
    );
    noteServerTime(board.checkedAt);
    return board;
  });
}

export function sendCheckIn(
  session: SessionCaller,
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

/** What this person may do here. Every route still checks it for itself. */
export function loadAccess(session: BusSession): Promise<Outcome<MyAccess>> {
  return attempt("bus-access", () =>
    ask(session, myAccessSchema, () =>
      transportGetMyAccess({ signal: signal() })
    )
  );
}

export function loadSavedStop(
  session: BusSession
): Promise<Outcome<SavedStop>> {
  return attempt("bus-saved-stop", () =>
    ask(session, savedStopSchema, () =>
      transportGetSavedStop({ signal: signal() })
    )
  );
}

/** The app asks where somebody gets on for work, so the way saved is that one. */
export function saveStop(
  session: SessionCaller,
  stopId: number
): Promise<Outcome<SavedStop>> {
  return attempt("bus-save-stop", () =>
    ask(session, savedStopSchema, () =>
      transportSetSavedStop({
        body: { direction: "inbound", stopId },
        signal: signal(),
      })
    )
  );
}

export function undoCheckIn(
  session: SessionCaller,
  body: CheckInUndoInput
): Promise<Outcome<CheckInUndoView>> {
  return attempt("bus-check-in-undo", () =>
    ask(session, checkInUndoViewSchema, () =>
      transportSetCheckInOff({ body, signal: signal() })
    )
  );
}
