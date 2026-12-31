import {
  approve,
  cancel,
  change,
  giveBack,
  receive,
  refuse,
  sendIt,
} from "@/lib/budget/data";
import {
  approveSchema,
  changeSchema,
  reasonSchema,
  receiveSchema,
  seenSchema,
} from "@/lib/budget/inputs";
import { budgetFormPage } from "@/lib/budget/pages";
import { post, stepRoute } from "@/lib/step-route";

export const dynamic = "force-dynamic";

/** The steps on a budget request. FastAPI checks who may take each. */
const STEPS = new Map([
  ["approve", post(approveSchema, "budget-approve", approve)],
  ["cancel", post(seenSchema, "budget-cancel", cancel)],
  ["change", post(changeSchema, "budget-change", change)],
  ["receive", post(receiveSchema, "budget-receive", receive)],
  ["refuse", post(reasonSchema, "budget-refuse", refuse)],
  ["return", post(reasonSchema, "budget-return", giveBack)],
  ["send", post(seenSchema, "budget-send", sendIt)],
]);

export const POST = stepRoute("budget", STEPS, budgetFormPage);
