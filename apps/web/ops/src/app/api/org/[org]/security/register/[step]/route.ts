import {
  newPatrolSchema,
  newPostSchema,
  reportSchema,
  startShiftSchema,
} from "@/lib/guarding/inputs";
import { airportQuery, securityFormPage } from "@/lib/guarding/pages";
import {
  addPatrol,
  addPost,
  sendReport,
  startShift,
} from "@/lib/guarding/steps";
import { post, stepRoute } from "@/lib/step-route";

export const dynamic = "force-dynamic";

/** What makes a new record. FastAPI checks the permission of each. */
const FORMS = new Map([
  [
    "patrol",
    post(newPatrolSchema, "guard-patrol", (t, s, _, b) => addPatrol(t, s, b)),
  ],
  ["post", post(newPostSchema, "guard-post", (t, s, _, b) => addPost(t, s, b))],
  [
    "report",
    post(
      reportSchema,
      "guard-report",
      (t, s, _, b) => sendReport(t, s, b),
      (back, raw) =>
        back + airportQuery((raw as { airport?: unknown } | null)?.airport)
    ),
  ],
  [
    "shift",
    post(startShiftSchema, "guard-shift", (t, s, _, b) => startShift(t, s, b)),
  ],
]);

const register = stepRoute("security", FORMS, securityFormPage);

export const POST = (
  request: Request,
  { params }: { params: Promise<{ org: string; step: string }> }
) =>
  register(request, {
    params: params.then((given) => ({ ...given, id: "register" })),
  });
