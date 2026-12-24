"use server";

import type { SentReportCreate } from "@barrelsgd/api-client";
import {
  aviationmetRecordSentReport,
  sentReportCreateSchema,
} from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { reportError } from "@/lib/report-error";
import type { NotSent } from "./home-loaders";
import { clientForAccount } from "./home-loaders";
import { loadOrganisation } from "./shift-loaders";

export type Recorded = NotSent | { ok: true };

const REFUSED: Partial<Record<number, string>> = {
  401: "Sign in again, then record it once more.",
  403: "Your account cannot record sent reports.",
  409: "This report was recorded meanwhile. Reload the page and look at it again.",
  422: "Check the times: a report cannot be sent in the future or long before its own time.",
};

/** Records that a report was sent. It sends nothing. `account` opened the page. */
export async function recordSent(
  account: string,
  entry: SentReportCreate
): Promise<Recorded> {
  const parsed = sentReportCreateSchema.safeParse(entry);
  if (!parsed.success) return { error: "Fill in both times, such as 14:05." };
  try {
    const signer = await clientForAccount(account);
    if ("error" in signer) return signer;
    const mine = await loadOrganisation();
    if (!(mine.ok && mine.data)) {
      return { error: "Your account could not be checked. Try again." };
    }
    const { data, response } = await aviationmetRecordSentReport({
      body: parsed.data,
      client: signer.client,
      headers: { "X-Barrels-Organisation": mine.data },
      throwOnError: false,
    });
    if (data) {
      revalidatePath("/");
      return { ok: true };
    }
    const refused = REFUSED[response?.status ?? 0];
    if (refused) return { error: refused };
    throw new Error("Recording a sent report failed");
  } catch (error) {
    reportError(error, "dashboard");
    return {
      error:
        "We cannot tell whether it was saved. Reload the page and look before you try again.",
    };
  }
}
