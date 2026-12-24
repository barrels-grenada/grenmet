import { ask, nameDeputy } from "@/lib/budget/data";
import { askSchema, deputySchema } from "@/lib/budget/inputs";
import { budgetFormPage } from "@/lib/budget/pages";
import { post, stepRoute } from "@/lib/step-route";

export const dynamic = "force-dynamic";

const register = stepRoute(
  "budget",
  new Map([
    ["ask", post(askSchema, "budget-ask", ask)],
    ["deputy", post(deputySchema, "budget-deputy", nameDeputy)],
  ]),
  budgetFormPage
);

/** A new request has no id yet, and an organisation has one deputy. */
export const POST = (
  request: Request,
  { params }: { params: Promise<{ org: string; step: string }> }
) =>
  register(request, {
    params: params.then((given) => ({ ...given, id: "register" })),
  });
