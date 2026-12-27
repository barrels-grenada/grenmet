import { NextResponse } from "next/server";
import {
  acceptSchema,
  airportsSchema,
  closeSchema,
  editPatrolSchema,
  editPostSchema,
  finishSchema,
  handoverSchema,
  incidentSchema,
  leaveSchema,
  noteSchema,
  placeSchema,
  pointSchema,
  startRoundSchema,
  takeSchema,
} from "@/lib/guarding/inputs";
import { securityFormPage } from "@/lib/guarding/pages";
import {
  acceptShift,
  addNote,
  checkPoint,
  closeReport,
  editPatrol,
  editPost,
  finishRound,
  handOver,
  leavePost,
  linkIncident,
  placePerson,
  setAirports,
  startRound,
  takePost,
} from "@/lib/guarding/steps";
import { post, stepRoute } from "@/lib/step-route";

export const dynamic = "force-dynamic";

/** The steps on each kind of record. FastAPI checks the permission of each. */
const PARTS = new Map(
  Object.entries({
    duties: { leave: post(leaveSchema, "guard-leave", leavePost) },
    patrols: {
      edit: post(editPatrolSchema, "guard-patrol", editPatrol),
      start: post(startRoundSchema, "guard-round", startRound),
    },
    posts: {
      edit: post(editPostSchema, "guard-post", editPost),
      place: post(placeSchema, "guard-place", placePerson),
      take: post(takeSchema, "guard-take", takePost),
    },
    reports: {
      close: post(closeSchema, "guard-close", closeReport),
      incident: post(incidentSchema, "guard-incident", linkIncident),
      note: post(noteSchema, "guard-note", addNote),
    },
    rounds: {
      finish: post(finishSchema, "guard-finish", finishRound),
      point: post(pointSchema, "guard-point", checkPoint),
    },
    shifts: {
      accept: post(acceptSchema, "guard-accept", acceptShift),
      handover: post(handoverSchema, "guard-handover", handOver),
    },
    staff: { airports: post(airportsSchema, "guard-airports", setAirports) },
  }).map(([part, steps]) => [
    part,
    stepRoute(
      `security/${part}`,
      new Map(Object.entries(steps)),
      securityFormPage
    ),
  ])
);

export async function POST(
  request: Request,
  context: {
    params: Promise<{ id: string; org: string; part: string; step: string }>;
  }
) {
  const run = PARTS.get((await context.params).part);
  return run
    ? run(request, context)
    : NextResponse.json({ error: "not-found" }, { status: 404 });
}
