import "server-only";

import {
  guardingBoardSchema,
  guardingGetBoard,
  guardingGetMe,
  guardingGetReport,
  guardingGetRound,
  guardingGetSetup,
  guardingGetShift,
  guardingListPeople,
  guardingListReports,
  guardingListShifts,
  guardingMeSchema,
  guardingSetupSchema,
  guardPeopleSchema,
  guardReportDetailSchema,
  guardReportPageSchema,
  guardRoundDetailSchema,
  guardShiftDetailSchema,
  guardShiftPageSchema,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { listIncidents, OpsApiError, orgRequest, safeId } from "@/lib/api";
import { PAGE_SIZE } from "@/lib/guarding/words";
import { load } from "@/lib/org-calls";

const AIRPORT = /^[A-Z]{4}$/u;
const NUMBER = /^[1-9]\d{0,4}$/u;

/** An address is typed by anybody: what is no airport or page number is left out. */
export const airportFrom = (given: string | undefined) =>
  given && AIRPORT.test(given) ? given : undefined;
export const pageFrom = (given: string | undefined) =>
  given && NUMBER.test(given) ? Number(given) : 1;

export const guardingMe = cache((token: string, orgId: string) =>
  orgRequest(token, orgId, guardingMeSchema, (client) =>
    guardingGetMe({ client }).unwrap()
  )
);

async function meOf(token: string, orgId: string) {
  const { can, user_id } = await guardingMe(token, orgId);
  return { can: new Set(can), userId: user_id };
}

const boardOf = (token: string, orgId: string, airport?: string) =>
  orgRequest(token, orgId, guardingBoardSchema, (client) =>
    guardingGetBoard({ client, query: { airport } }).unwrap()
  );
export type Board = Awaited<ReturnType<typeof boardOf>>;

/** How things stand, and for a supervisor who can be placed. */
export function loadBoard(token: string, slug: string, airport?: string) {
  return load(token, slug, async (orgId) => {
    const [me, board] = await Promise.all([
      meOf(token, orgId),
      boardOf(token, orgId, airport),
    ]);
    const at = board.airport;
    const people =
      at &&
      me.can.has("guarding.duties.assign") &&
      me.can.has("guarding.people.read")
        ? await orgRequest(token, orgId, guardPeopleSchema, (client) =>
            guardingListPeople({ client, query: { airport: at } }).unwrap()
          )
        : null;
    return { ...me, board, people: people?.data ?? [] };
  });
}

export function loadRound(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const [me, round] = await Promise.all([
      meOf(token, orgId),
      orgRequest(token, orgId, guardRoundDetailSchema, (client) =>
        guardingGetRound({ client, path: { round_id: safeId(id) } }).unwrap()
      ),
    ]);
    return { ...me, round };
  });
}

/** The shift; while it runs, how things stand now is what a handover would keep. */
export function loadShift(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const [me, shift] = await Promise.all([
      meOf(token, orgId),
      orgRequest(token, orgId, guardShiftDetailSchema, (client) =>
        guardingGetShift({ client, path: { shift_id: safeId(id) } }).unwrap()
      ),
    ]);
    return { ...me, shift };
  });
}

export function loadShifts(
  token: string,
  slug: string,
  airport: string | undefined,
  page: number
) {
  return load(token, slug, async (orgId) => {
    const board = await boardOf(token, orgId, airport);
    const shifts = board.airport
      ? await orgRequest(token, orgId, guardShiftPageSchema, (client) =>
          guardingListShifts({
            client,
            query: { airport: board.airport ?? "", page, size: PAGE_SIZE },
          }).unwrap()
        )
      : null;
    return { airport: board.airport, airports: board.airports, shifts };
  });
}

/** All reports for a reader, otherwise the person's own: FastAPI decides. */
export function loadReports(
  token: string,
  slug: string,
  open: boolean,
  page: number
) {
  return load(token, slug, async (orgId) => {
    const [me, reports] = await Promise.all([
      meOf(token, orgId),
      orgRequest(token, orgId, guardReportPageSchema, (client) =>
        guardingListReports({
          client,
          query: { is_open: open, page, size: PAGE_SIZE },
        }).unwrap()
      ),
    ]);
    return { ...me, reports };
  });
}

/** The airport of the person's board, chosen first in a new report. */
export function loadNewReport(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [me, board] = await Promise.all([
      meOf(token, orgId),
      boardOf(token, orgId),
    ]);
    return { ...me, airport: board.airport };
  });
}

/** The open incidents to link: none without the right to read them, null when the list failed. */
async function openIncidents(token: string, orgId: string, page: number) {
  try {
    const { data, ...paging } = await listIncidents(token, orgId, "open", page);
    return { ...paging, data: data.map(({ id, title }) => ({ id, title })) };
  } catch (error) {
    return error instanceof OpsApiError && error.status === 403
      ? undefined
      : null;
  }
}

export function loadReport(
  token: string,
  slug: string,
  id: string,
  page: number
) {
  return load(token, slug, async (orgId) => {
    const [me, report] = await Promise.all([
      meOf(token, orgId),
      orgRequest(token, orgId, guardReportDetailSchema, (client) =>
        guardingGetReport({ client, path: { report_id: safeId(id) } }).unwrap()
      ),
    ]);
    const incidents =
      me.can.has("guarding.reports.link") && !report.incident_id
        ? await openIncidents(token, orgId, page)
        : undefined;
    return { ...me, incidents, report };
  });
}

export function loadSetup(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [me, setup] = await Promise.all([
      meOf(token, orgId),
      orgRequest(token, orgId, guardingSetupSchema, (client) =>
        guardingGetSetup({ client }).unwrap()
      ),
    ]);
    return { ...me, ...setup };
  });
}
