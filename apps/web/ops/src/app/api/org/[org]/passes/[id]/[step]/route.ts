import {
  approveSchema,
  correctSchema,
  issueSchema,
  nothingSchema,
  reasonSchema,
  reviewSchema,
} from "@/lib/passes/inputs";
import { passFormPage } from "@/lib/passes/pages";
import {
  approve,
  correct,
  issue,
  refuse,
  reportLost,
  returnCard,
  revoke,
  sendBack,
} from "@/lib/passes/steps";
import { post, stepRoute } from "@/lib/step-route";

export const dynamic = "force-dynamic";

/** The steps on a pass. FastAPI checks the permission of each. */
const STEPS = new Map([
  ["approve", post(approveSchema, "pass-approve", approve)],
  ["correct", post(correctSchema, "pass-correct", correct)],
  ["issue", post(issueSchema, "pass-issue", issue)],
  ["lost", post(reasonSchema, "pass-lost", reportLost)],
  ["refuse", post(reviewSchema, "pass-refuse", refuse)],
  ["return", post(reviewSchema, "pass-return", sendBack)],
  ["return-card", post(nothingSchema, "pass-return-card", returnCard)],
  ["revoke", post(reasonSchema, "pass-revoke", revoke)],
]);

export const POST = stepRoute("passes", STEPS, passFormPage);
