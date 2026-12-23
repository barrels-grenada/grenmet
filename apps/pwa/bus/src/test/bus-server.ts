import type { DriverRuns, NextBusBoard, RunView } from "@barrelsgd/api-client";
import { momentOn } from "@/lib/clock";
import type { Timetable } from "@/lib/timetable";
import { json, loginBody, routeFetch } from "@/test/bus-fetch";

const API = "/api/v1/transport";

export interface SentMark {
  readonly body: {
    readonly deviceTime: string;
    readonly runId: number;
    readonly step: string;
    readonly stopSequence: number | null;
  };
  readonly key: string | null;
}

interface World {
  board: (() => NextBusBoard) | "forbidden";
  /** Answers one mark, or null to accept it. */
  onMark: (mark: SentMark) => Response | null;
  runs: (() => DriverRuns) | "forbidden" | "down";
  serverTime: () => Date;
  timetable: Timetable;
}

const FORBIDDEN = () => json(403, { detail: "Not allowed" });

/** The Bus part of the API, as far as the phone sees it. */
export function busServer(over: Partial<World> & Pick<World, "timetable">) {
  const marks: SentMark[] = [];
  const checkIns: unknown[] = [];
  const world: World = {
    board: "forbidden",
    onMark: () => null,
    runs: "forbidden",
    serverTime: () => new Date(),
    ...over,
  };
  let runs: RunView[] | null = null;

  const login = () => {
    const now = world.serverTime();
    const body = loginBody({});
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
    return { ...answer, runs: runs ?? answer.runs };
  };

  const spy = routeFetch({
    "GET /api/cap/warnings": () => json(503, {}),
    "GET /api/v1/notifications": () => json(503, {}),
    "GET /api/v1/transport/catalogue": () =>
      json(200, world.timetable.catalogue),
    [`GET ${API}/me/runs`]: () => {
      const answer = current();
      if (answer) {
        return json(200, answer);
      }
      return world.runs === "down" ? json(503, {}) : FORBIDDEN();
    },
    [`GET ${API}/me/stops/1/next-bus`]: () =>
      typeof world.board === "string" ? FORBIDDEN() : json(200, world.board()),
    [`GET ${API}/me/stops/4/next-bus`]: () =>
      typeof world.board === "string" ? FORBIDDEN() : json(200, world.board()),
    [`GET ${API}/timetable/current`]: () => json(200, world.timetable.detail),
    [`POST ${API}/me/check-ins`]: async (request) => {
      const body = await request.json();
      checkIns.push(body);
      return json(200, {
        ...body,
        checkedInAt: world.serverTime().toISOString(),
      });
    },
    [`POST ${API}/me/run-steps`]: async (request) => {
      const mark: SentMark = {
        body: await request.json(),
        key: request.headers.get("Idempotency-Key"),
      };
      const refusal = world.onMark(mark);
      if (refusal) {
        return refusal;
      }
      const applied = !marks.some((item) => item.key === mark.key);
      marks.push(mark);
      const all = current()?.runs ?? [];
      const arrived = world.serverTime().toISOString();
      runs = all.map((run) =>
        run.runId === mark.body.runId ? moved(run, mark, arrived) : run
      );
      return json(200, {
        applied,
        run: runs.find((run) => run.runId === mark.body.runId),
      });
    },
    "POST /api/v1/auth/sessions/logout": () => json(200, {}),
    "POST /api/v1/auth/sessions/refresh": login,
  });
  return { checkIns, marks, spy, world };
}

/** Like the API: the time a mark arrives is the record. */
function moved(run: RunView, { body }: SentMark, arrived: string): RunView {
  if (body.step === "end") {
    return { ...run, endedAt: arrived, status: "ended" };
  }
  return {
    ...run,
    startedAt: run.startedAt ?? arrived,
    status: "under_way",
    stops: run.stops.map((stop) =>
      stop.sequence === body.stopSequence
        ? { ...stop, reachedAt: stop.reachedAt ?? arrived }
        : stop
    ),
  };
}

export const clockAt = (day: string, time: string) => momentOn(day, time);
