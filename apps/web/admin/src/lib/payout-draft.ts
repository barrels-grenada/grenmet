import "server-only";

import { cookies } from "next/headers";
import type { PayoutInput } from "@/lib/payment-form";
import { parsePayout } from "@/lib/payment-form";

/**
 * The payout being reviewed (#2368). The amount, reference and note stay out of
 * the address, so they never reach browser history, request logs or a Referer
 * header: the review page and the step-up return read them from this cookie.
 * It is readable by the server only, sent only to `/payments` and lives for 15
 * minutes. The confirmed action still re-parses the values it posts.
 */
export const PAYOUT_DRAFT_COOKIE = "admin_payout_draft";

const DRAFT_PATH = "/payments";
const DRAFT_SECONDS = 15 * 60;
const CENTS = 100;

/** 125050 -> "1250.50": the plain-dollars form `parsePayout` reads. */
function plainDollars(minor: number): string {
  return `${Math.floor(minor / CENTS)}.${String(minor % CENTS).padStart(2, "0")}`;
}

export async function savePayoutDraft(payout: PayoutInput): Promise<void> {
  const store = await cookies();
  store.set(
    PAYOUT_DRAFT_COOKIE,
    JSON.stringify({
      organisation_id: payout.organisationId,
      amount: plainDollars(payout.amountMinor),
      reference: payout.reference,
      note: payout.note ?? "",
    }),
    {
      httpOnly: true,
      maxAge: DRAFT_SECONDS,
      path: DRAFT_PATH,
      sameSite: "strict",
      secure: true,
    }
  );
}

/** The draft under review, or undefined when there is none, it expired or it does not parse. */
export async function readPayoutDraft(): Promise<PayoutInput | undefined> {
  const raw = (await cookies()).get(PAYOUT_DRAFT_COOKIE)?.value;
  if (!raw) return undefined;
  let values: unknown;
  try {
    values = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof values !== "object" || values === null) return undefined;
  const text = (key: string): string | undefined => {
    const value: unknown = (values as Record<string, unknown>)[key];
    return typeof value === "string" ? value : undefined;
  };
  const parsed = parsePayout({
    organisation_id: text("organisation_id"),
    amount: text("amount"),
    reference: text("reference"),
    note: text("note"),
  });
  return parsed.ok ? parsed.value : undefined;
}

export async function clearPayoutDraft(): Promise<void> {
  (await cookies()).delete({ name: PAYOUT_DRAFT_COOKIE, path: DRAFT_PATH });
}
