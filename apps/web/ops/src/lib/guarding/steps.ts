import "server-only";

import {
  guardDutyPublicSchema,
  guardingAcceptShift,
  guardingAddReportNote,
  guardingAssignPost,
  guardingCheckPoint,
  guardingCloseReport,
  guardingCreatePatrol,
  guardingCreatePost,
  guardingCreateReport,
  guardingFinishRound,
  guardingHandOverShift,
  guardingLeavePost,
  guardingLinkReport,
  guardingSetAirports,
  guardingStartRound,
  guardingStartShift,
  guardingTakePost,
  guardingUpdatePatrol,
  guardingUpdatePost,
  guardPatrolPublicSchema,
  guardPostPublicSchema,
  guardReportDetailSchema,
  guardRoundDetailSchema,
  guardShiftDetailSchema,
  guardStaffAirportsSchema,
} from "@barrelsgd/api-client";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { orgRequest, safeId } from "@/lib/api";
import type {
  acceptSchema,
  airportsSchema,
  closeSchema,
  editPatrolSchema,
  editPostSchema,
  finishSchema,
  handoverSchema,
  incidentSchema,
  leaveSchema,
  newPatrolSchema,
  newPostSchema,
  noteSchema,
  placeSchema,
  pointSchema,
  reportSchema,
  startRoundSchema,
  startShiftSchema,
  takeSchema,
} from "@/lib/guarding/inputs";
import { SECURITY_SUBJECT } from "@/lib/guarding/pages";
import { onceHeaders } from "@/lib/once";
import { write } from "@/lib/org-calls";

/** What a 409 means when the API gave no words. */
const CHANGED =
  "This changed since you opened the page, or that step is not possible now. Look at it as it is.";

type Form = keyof typeof SECURITY_SUBJECT;
type Client = Parameters<Parameters<typeof orgRequest>[3]>[0];

/** One call, and the page to open when it went in. */
function step<S extends z.ZodType>(
  token: string,
  slug: string,
  form: Form,
  schema: S,
  call: (client: Client) => Promise<unknown>,
  page: string | ((answer: z.output<S>) => string)
): Promise<ActionResult> {
  return write(token, slug, CHANGED, async (orgId) => {
    const answer = await orgRequest(token, orgId, schema, call);
    const path = typeof page === "string" ? page : page(answer);
    return {
      kind: "ok",
      message: SECURITY_SUBJECT[form],
      to: `/${encodeURIComponent(slug)}/security${path}`,
    };
  });
}

const boardAt = (airport: string | undefined) =>
  airport ? `?airport=${airport}` : "";
const recordAt = (part: string, id: string) =>
  `/${part}/${encodeURIComponent(id)}`;

export const takePost = (
  token: string,
  slug: string,
  id: string,
  { shown, ...form }: z.output<typeof takeSchema>
) => {
  const body = { ...form, post_id: safeId(id) };
  return step(
    token,
    slug,
    "guard-take",
    guardDutyPublicSchema,
    (client) => guardingTakePost({ body, client }).unwrap(),
    boardAt(shown)
  );
};

export const placePerson = (
  token: string,
  slug: string,
  id: string,
  { shown, ...form }: z.output<typeof placeSchema>
) => {
  const body = { ...form, post_id: safeId(id) };
  return step(
    token,
    slug,
    "guard-place",
    guardDutyPublicSchema,
    (client) => guardingAssignPost({ body, client }).unwrap(),
    boardAt(shown)
  );
};

export const leavePost = (
  token: string,
  slug: string,
  id: string,
  { shown, ...body }: z.output<typeof leaveSchema>
) =>
  step(
    token,
    slug,
    "guard-leave",
    guardDutyPublicSchema,
    (client) =>
      guardingLeavePost({
        body,
        client,
        path: { duty_id: safeId(id) },
      }).unwrap(),
    boardAt(shown)
  );

export const startRound = (
  token: string,
  slug: string,
  id: string,
  _: z.output<typeof startRoundSchema>
) =>
  step(
    token,
    slug,
    "guard-round",
    guardRoundDetailSchema,
    (client) =>
      guardingStartRound({ body: { patrol_id: safeId(id) }, client }).unwrap(),
    (round) => recordAt("rounds", round.id)
  );

export const checkPoint = (
  token: string,
  slug: string,
  id: string,
  { point, result, text }: z.output<typeof pointSchema>
) =>
  step(
    token,
    slug,
    "guard-point",
    guardRoundDetailSchema,
    (client) =>
      guardingCheckPoint({
        // Text left in the field of a point that is in order is about nothing.
        body: { result, text: result === "problem" ? text : null },
        client,
        path: { point_id: point, round_id: safeId(id) },
      }).unwrap(),
    recordAt("rounds", id)
  );

export const finishRound = (
  token: string,
  slug: string,
  id: string,
  body: z.output<typeof finishSchema>
) =>
  step(
    token,
    slug,
    "guard-finish",
    guardRoundDetailSchema,
    (client) =>
      guardingFinishRound({
        body,
        client,
        path: { round_id: safeId(id) },
      }).unwrap(),
    recordAt("rounds", id)
  );

export const startShift = (
  token: string,
  slug: string,
  body: z.output<typeof startShiftSchema>
) =>
  step(
    token,
    slug,
    "guard-shift",
    guardShiftDetailSchema,
    (client) => guardingStartShift({ body, client }).unwrap(),
    boardAt(body.airport)
  );

export const handOver = (
  token: string,
  slug: string,
  id: string,
  body: z.output<typeof handoverSchema>
) =>
  step(
    token,
    slug,
    "guard-handover",
    guardShiftDetailSchema,
    (client) =>
      guardingHandOverShift({
        body,
        client,
        path: { shift_id: safeId(id) },
      }).unwrap(),
    recordAt("shifts", id)
  );

export const acceptShift = (
  token: string,
  slug: string,
  id: string,
  body: z.output<typeof acceptSchema>
) =>
  step(
    token,
    slug,
    "guard-accept",
    guardShiftDetailSchema,
    (client) =>
      guardingAcceptShift({
        body,
        client,
        path: { shift_id: safeId(id) },
      }).unwrap(),
    recordAt("shifts", id)
  );

export const sendReport = (
  token: string,
  slug: string,
  { request, ...body }: z.output<typeof reportSchema>
) =>
  step(
    token,
    slug,
    "guard-report",
    guardReportDetailSchema,
    (client) =>
      guardingCreateReport({
        body,
        client,
        headers: onceHeaders(request),
      }).unwrap(),
    (report) => recordAt("reports", report.id)
  );

export const addNote = (
  token: string,
  slug: string,
  id: string,
  { request, text }: z.output<typeof noteSchema>
) =>
  step(
    token,
    slug,
    "guard-note",
    guardReportDetailSchema,
    (client) =>
      guardingAddReportNote({
        body: { text },
        client,
        headers: onceHeaders(request),
        path: { report_id: safeId(id) },
      }).unwrap(),
    recordAt("reports", id)
  );

export const closeReport = (
  token: string,
  slug: string,
  id: string,
  body: z.output<typeof closeSchema>
) =>
  step(
    token,
    slug,
    "guard-close",
    guardReportDetailSchema,
    (client) =>
      guardingCloseReport({
        body,
        client,
        path: { report_id: safeId(id) },
      }).unwrap(),
    recordAt("reports", id)
  );

export const linkIncident = (
  token: string,
  slug: string,
  id: string,
  body: z.output<typeof incidentSchema>
) =>
  step(
    token,
    slug,
    "guard-incident",
    guardReportDetailSchema,
    (client) =>
      guardingLinkReport({
        body,
        client,
        path: { report_id: safeId(id) },
      }).unwrap(),
    recordAt("reports", id)
  );

export const addPost = (
  token: string,
  slug: string,
  body: z.output<typeof newPostSchema>
) =>
  step(
    token,
    slug,
    "guard-post",
    guardPostPublicSchema,
    (client) => guardingCreatePost({ body, client }).unwrap(),
    "/setup"
  );

export const editPost = (
  token: string,
  slug: string,
  id: string,
  body: z.output<typeof editPostSchema>
) =>
  step(
    token,
    slug,
    "guard-post",
    guardPostPublicSchema,
    (client) =>
      guardingUpdatePost({
        body,
        client,
        path: { post_id: safeId(id) },
      }).unwrap(),
    "/setup"
  );

export const setAirports = (
  token: string,
  slug: string,
  id: string,
  body: z.output<typeof airportsSchema>
) =>
  step(
    token,
    slug,
    "guard-airports",
    guardStaffAirportsSchema,
    (client) =>
      guardingSetAirports({
        body,
        client,
        path: { user_id: safeId(id) },
      }).unwrap(),
    "/setup"
  );

export const addPatrol = (
  token: string,
  slug: string,
  body: z.output<typeof newPatrolSchema>
) =>
  step(
    token,
    slug,
    "guard-patrol",
    guardPatrolPublicSchema,
    (client) => guardingCreatePatrol({ body, client }).unwrap(),
    "/setup"
  );

export const editPatrol = (
  token: string,
  slug: string,
  id: string,
  body: z.output<typeof editPatrolSchema>
) =>
  step(
    token,
    slug,
    "guard-patrol",
    guardPatrolPublicSchema,
    (client) =>
      guardingUpdatePatrol({
        body,
        client,
        path: { patrol_id: safeId(id) },
      }).unwrap(),
    "/setup"
  );
