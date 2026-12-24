import { post, stepRoute } from "@/lib/step-route";
import {
  checkConfirmSchema,
  checkSaveSchema,
  checkStartSchema,
  documentSchema,
  endSchema,
  itemBackSchema,
  itemLostSchema,
  itemSchema,
  nothingSchema,
  withdrawSchema,
} from "@/lib/tenancies/inputs";
import { tenancyFormPage } from "@/lib/tenancies/pages";
import {
  addDocument,
  confirmCheck,
  endTenancy,
  giveNotice,
  handOut,
  itemBack,
  itemLost,
  saveCheck,
  startCheck,
  startTenancy,
  withdrawDocument,
} from "@/lib/tenancies/steps";

export const dynamic = "force-dynamic";

/** The steps on a tenancy. FastAPI checks the permission of each. */
const STEPS = new Map([
  [
    "check-confirm",
    post(checkConfirmSchema, "tenancy-check-confirm", confirmCheck),
  ],
  ["check-save", post(checkSaveSchema, "tenancy-check-save", saveCheck)],
  ["check-start", post(checkStartSchema, "tenancy-check-start", startCheck)],
  ["document", post(documentSchema, "tenancy-document", addDocument)],
  ["end", post(endSchema, "tenancy-end", endTenancy)],
  ["item", post(itemSchema, "tenancy-item", handOut)],
  ["item-back", post(itemBackSchema, "tenancy-item-back", itemBack)],
  ["item-lost", post(itemLostSchema, "tenancy-item-lost", itemLost)],
  ["notice", post(nothingSchema, "tenancy-notice", giveNotice)],
  ["start", post(nothingSchema, "tenancy-start", startTenancy)],
  ["withdraw", post(withdrawSchema, "tenancy-withdraw", withdrawDocument)],
]);

export const POST = stepRoute("tenancies", STEPS, tenancyFormPage);
