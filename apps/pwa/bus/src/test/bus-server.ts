import type {
  DriverRuns,
  NextBusBoard,
  RunStepKind,
  RunView,
  SavedStop,
  TransportDirection,
} from "@barrelsgd/api-client";
import { MINUTE_MS } from "@/lib/clock";
import type { Timetable } from "@/lib/timetable";
import { PALM_ROW } from "@/test/bus-data";
import { json, loginBody, routeFetch } from "@/test/bus-fetch";

const API = "/api/v1/transport";
/** The API takes a mark back for this long after it arrived. */
const UNDO_MS = 5 * MINUTE_MS;

export interface SentMark {
  /** The access token it came with. */
  readonly as: string | null;
  readonly body: {
    readonly correctsKey?: string | null;
    readonly deviceTime: string;
    readonly runId: number;
    readonly step: RunStepKind;
    readonly stopId: number | null;
    readonly stopSequence: number | null;
  };
  readonly key: string | null;
}

interface World {
  board: ((direction: string | null) => NextBusBoard) | "forbidden";
  /** Answers one check-in, or null to accept it. */
  onCheckIn: () => Response | null;
  /** Answers one mark, or null to accept it. */
  onMark: (mark: SentMark) => Response | Promise<Response> | null;
  /** Answers one refresh, or null to renew the session. */
  onRefresh: () => Response | Promise<Response> | null;
  /** Answers one saved stop, or null to keep it. */
  onSaveStop: () => Response | null;
  /** Answers one sign-out before the server has done it. */
  onSignOut: () => void;
  /** Answers the return from auth.barrels.gd with a session. */
  redeem: () => Response | Promise<Response>;
  runs: (() => DriverRuns) | "forbidden" | "down";
  savedStop: SavedStop;
  serverTime: () => Date;
  /** Whose session the phone holds; another window can change it. */
  signedIn: Parameters<typeof loginBody>[0];
  timetable: Timetable;
}

export const NO_STOP: SavedStop = {
  direction: null,
  stopId: null,
  stopName: null,
};

const FORBIDDEN = () => json(403, { detail: "Not allowed" });

/** The Bus part of the API, as far as the phone sees it. */
export function busServer(over: Partial<World> & Pick<World, "timetable">) {
  const marks: SentMark[] = [];
  const checkIns: unknown[] = [];
  /** The session tokens the server was told to end, in order. */
  const ended: string[] = [];
  const checkInUndos: unknown[] = [];
  const world: World = {
    board: "forbidden",
    onCheckIn: () => null,
    onMark: () => null,
    onRefresh: () => null,
    onSaveStop: () => null,
    onSignOut: () => undefined,
    redeem: () => json(400, { detail: "Not asked for in this test" }),
    runs: "forbidden",
    savedStop: NO_STOP,
    serverTime: () => new Date(),
    signedIn: {},
    ...over,
  };
  let runs: RunView[] | null = null;

  const login = () => {
    const now = world.serverTime();
    const body = loginBody(world.signedIn);
    return json(200, {
      ...body,
      session: { ...body.session, last_used_at: now.toISOString() },
    });
  };
  const current = () => {
    if (typeof world.runs === "string") {
      return null;
    }
    const answer = world.runs();
    return {
      ...answer,
      checkedAt: world.serverTime().toISOString(),
      runs: runs ?? answer.runs,
    };
  };
  const undoUntil = () =>
    new Date(world.serverTime().getTime() + UNDO_MS).toISOString();

  const spy = routeFetch({
    "GET /api/cap/warnings": () => json(503, {}),
    // Like the API: this route takes the account sign-in, not the Bus app's.
    "GET /api/v1/notifications": () => json(401, { detail: "Not signed in" }),
    "GET /api/v1/transport/catalogue": () =>
      json(200, world.timetable.catalogue),
    [`GET ${API}/me/access`]: () =>
      json(200, {
        canDrive: world.runs !== "forbidden",
        canRide: world.board !== "forbidden",
        canUseOffice: false,
      }),
    [`GET ${API}/me/runs`]: () => {
      const answer = current();
      if (answer) {
        return json(200, answer);
      }
      return world.runs === "down" ? json(503, {}) : FORBIDDEN();
    },
    [`GET ${API}/me/saved-stop`]: () => json(200, world.savedStop),
    [`GET ${API}/me/stops/4/next-bus`]: (request) =>
      typeof world.board === "string"
        ? FORBIDDEN()
        : json(
            200,
            world.board(new URL(request.url).searchParams.get("direction"))
          ),
    [`GET ${API}/timetable/current`]: () => json(200, world.timetable.detail),
    [`POST ${API}/me/check-in-undos`]: async (request) => {
      const body = await request.json();
      checkInUndos.push(body);
      return json(200, { ...body, removed: true });
    },
    [`POST ${API}/me/check-ins`]: async (request) => {
      const body = await request.json();
      const refusal = world.onCheckIn();
      if (refusal) {
        return refusal;
      }
      checkIns.push(body);
      return json(200, {
        ...body,
        checkedInAt: world.serverTime().toISOString(),
        runId: 11,
        undoUntil: undoUntil(),
      });
    },
    [`POST ${API}/me/run-steps`]: async (request) => {
      const mark: SentMark = {
        as: request.headers.get("Authorization"),
        body: await request.json(),
        key: request.headers.get("Idempotency-Key"),
      };
      const refusal = await world.onMark(mark);
      if (refusal) {
        return refusal;
      }
      const applied = !marks.some((item) => item.key === mark.key);
      marks.push(mark);
      const all = current()?.runs ?? [];
      const arrived = world.serverTime().toISOString();
      runs = all.map((run) =>
        run.runId === mark.body.runId
          ? moved(run, mark, arrived, undoUntil())
          : run
      );
      return json(200, {
        applied,
        run: runs.find((run) => run.runId === mark.body.runId),
      });
    },
    [`PUT ${API}/me/saved-stop`]: async (request) => {
      const refusal = world.onSaveStop();
      if (refusal) {
        return refusal;
      }
      const body: { direction: TransportDirection; stopId: number } =
        await request.json();
      world.savedStop = { ...body, stopName: PALM_ROW.name };
      return json(200, world.savedStop);
    },
    "POST /api/v1/auth/apps/bus/handoff/redeem": () => world.redeem(),
    "POST /api/v1/auth/sessions/logout": async (request) => {
      const body: { session_token: string } = await request.json();
      ended.push(body.session_token);
      world.onSignOut();
      return json(200, {});
    },
    "POST /api/v1/auth/sessions/refresh": () => world.onRefresh() ?? login(),
  });
  return { checkIns, checkInUndos, ended, marks, spy, world };
}

/**
 * Like the API: every mark keeps the time it was pressed, a start and an end
 * beside the time they arrived; the time to take one back counts from the arrival.
 */
function moved(
  run: RunView,
  { body, key }: SentMark,
  arrived: string,
  until: string
): RunView {
  switch (body.step) {
    case "end":
      return {
        ...run,
        endedAt: arrived,
        endedPressedAt: body.deviceTime,
        reopenKey: key,
        reopenUntil: until,
        status: "ended",
      };
    case "reopen":
      return {
        ...run,
        endedAt: null,
        endedPressedAt: null,
        reopenKey: null,
        reopenUntil: null,
        status: "under_way",
      };
    case "undo":
      return {
        ...run,
        stops: run.stops.map((stop) =>
          stop.sequence === body.stopSequence
            ? { ...stop, reachedAt: null }
            : stop
        ),
        undoStopKey: null,
        undoStopSequence: null,
        undoStopUntil: null,
      };
    default:
      return {
        ...run,
        startedAt: run.startedAt ?? arrived,
        startedPressedAt:
          body.step === "start" ? body.deviceTime : run.startedPressedAt,
        status: "under_way",
        stops: run.stops.map((stop) =>
          stop.sequence === body.stopSequence
            ? { ...stop, reachedAt: stop.reachedAt ?? body.deviceTime }
            : stop
        ),
        undoStopKey: body.stopSequence === null ? null : key,
        undoStopSequence: body.stopSequence,
        undoStopUntil: body.stopSequence === null ? null : until,
      };
  }
}
