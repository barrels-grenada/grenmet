"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { PaymentNoticeCode } from "@/lib/payment-form";
import { parsePayout, paymentNoticeForStatus } from "@/lib/payment-form";
import { createPayout } from "@/lib/payments-api";
import { clearPayoutDraft, savePayoutDraft } from "@/lib/payout-draft";
import { reportError } from "@/lib/report-error";
import { requireGate } from "@/lib/staff-gate";
import { STEP_UP_NOTICE, stepUpRequired } from "@/lib/step-up";

// Two steps. `proposePayoutAction` keeps the typed payout in a short-lived,
// server-only draft (`lib/payout-draft.ts`) and opens the review on the page;
// the amount, reference and note never go in the address (#2368).
// `recordPayoutAction` is the confirmed POST: it validates, proxies to FastAPI
// (which locks the organisation and refuses more than the balance owed) and
// redirects with a fixed notice code.

const SERVER_ERROR = 500;
const REQUEST_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const INVALID = "/payments?notice=payout-invalid#payout-heading";
/** The review, read back from the draft. */
const REVIEW = "/payments?payout=review#payout-heading";
/**
 * Back to the same review with the step-up notice. The code form sits above the
 * payout heading, so the address points at the form. Nothing was recorded and
 * nothing is submitted again.
 */
const STEP_UP_BACK =
  `/payments?payout=review&notice=${STEP_UP_NOTICE}#payout-step-up` as const;

function payoutFields(formData: FormData) {
  return parsePayout({
    organisation_id: String(formData.get("organisation_id") ?? ""),
    amount: String(formData.get("amount") ?? ""),
    reference: String(formData.get("reference") ?? ""),
    note: String(formData.get("note") ?? ""),
  });
}

/** Step 1: check the typed payout and open the review. Nothing is recorded. */
export async function proposePayoutAction(formData: FormData): Promise<never> {
  const gate = await requireGate("/payments");
  if (gate.status !== "staff") redirect("/");
  const parsed = payoutFields(formData);
  if (!parsed.ok) redirect(INVALID);
  await savePayoutDraft(parsed.value);
  redirect(REVIEW);
}

/** Leave the review: the draft is removed now rather than when it expires. */
export async function cancelPayoutAction(): Promise<never> {
  const gate = await requireGate("/payments");
  if (gate.status !== "staff") redirect("/");
  await clearPayoutDraft();
  redirect("/payments#payout-heading");
}

export async function recordPayoutAction(formData: FormData): Promise<never> {
  const gate = await requireGate("/payments");
  if (gate.status !== "staff") redirect("/");
  const parsed = payoutFields(formData);
  if (!parsed.ok) redirect(INVALID);
  // One id per confirmation page, so a double click or a retry cannot record
  // the payout twice: FastAPI returns the first entry for a repeated id.
  const requestId = String(formData.get("request_id") ?? "");
  if (!REQUEST_ID.test(requestId)) redirect(INVALID);

  let notice: PaymentNoticeCode = "payout-recorded";
  try {
    await createPayout(gate.accessToken, {
      organisation_id: parsed.value.organisationId,
      amount_minor: parsed.value.amountMinor,
      currency: "XCD",
      reference: parsed.value.reference,
      note: parsed.value.note,
      request_id: requestId,
    });
  } catch (error) {
    if (stepUpRequired(error)) {
      // Renew the draft's short window: the person comes back to the same review.
      await savePayoutDraft(parsed.value);
      redirect(STEP_UP_BACK);
    }
    if (!isAuthApiError(error)) throw error;
    if (error.status === 401) redirect("/signin?sign_in=expired");
    if (error.status >= SERVER_ERROR) reportError(error, "admin-payments");
    notice = paymentNoticeForStatus(error.status);
  }
  await clearPayoutDraft();
  revalidatePath("/payments");
  redirect(`/payments?notice=${notice}#payout-heading`);
}
