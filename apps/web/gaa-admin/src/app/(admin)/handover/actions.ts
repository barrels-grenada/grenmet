"use server";

import type {
  createClient,
  HandoverAccept,
  HandoverCorrection,
  HandoverCreate,
  HandoverLine,
  RemovalReason,
} from "@barrelsgd/api-client";
import {
  aviationmetAcceptHandover,
  aviationmetAddHandoverCorrection,
  aviationmetCreateHandover,
  aviationmetRemoveFromHandover,
  handoverCorrectionSchema,
  handoverCreateSchema,
  handoverRemovalSchema,
} from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { reportError } from "@/lib/report-error";
import { SHIFTS } from "@/lib/shift/duties";
import { HANDOVERS_ON_A_PAGE } from "@/lib/shift/handover";
import type { NotSent } from "../_components/home-loaders";
import { clientForAccount } from "../_components/home-loaders";
import { loadOrganisation } from "../_components/shift-loaders";
import { fillIn } from "./fill-in";
import { when } from "./handover-view";
import { NO_ANSWER } from "./no-answer";

export type Outcome = (NotSent & { conflict?: true }) | { ok: true };

interface Answer {
  data?: unknown;
  error?: unknown;
  response?: { status: number };
}

/** The API's own sentence; a validation answer carries a list instead. */
function sentence(error: unknown): string | null {
  const detail =
    typeof error === "object" && error !== null && "detail" in error
      ? error.detail
      : null;
  return typeof detail === "string" ? detail : null;
}

/** What each request here has in common. */
interface Request {
  client: ReturnType<typeof createClient>;
  headers: { "X-Barrels-Organisation": string };
  throwOnError: false;
}

/** `account` opened the page: nobody else signs what stands on it. */
async function send(
  account: string,
  ask: (request: Request) => Promise<Answer>,
  refreshOnConflict = false
): Promise<Outcome> {
  try {
    const signer = await clientForAccount(account);
    if ("error" in signer) return signer;
    const mine = await loadOrganisation();
    if (!mine.ok) {
      return {
        error:
          "Nothing was sent, because your account could not be checked. Try again. If it keeps failing, sign in again in another tab first.",
      };
    }
    if (!mine.data) {
      return { error: "Your account cannot write a shift handover." };
    }
    const { data, error, response } = await ask({
      client: signer.client,
      headers: { "X-Barrels-Organisation": mine.data },
      throwOnError: false,
    });
    if (data) {
      revalidatePath("/handover");
      return { ok: true };
    }
    switch (response?.status) {
      case 401:
        return { error: "Sign in again, then send it once more." };
      case 403:
        return {
          error:
            sentence(error) ?? "Your account cannot write a shift handover.",
        };
      case 409:
        if (refreshOnConflict) {
          revalidatePath("/handover");
          return {
            error: sentence(error) ?? "Read the handover again before saving.",
            conflict: true,
          };
        }
        return {
          error: `${sentence(error) ?? "The handover has changed."} Copy your notes before you reload the page.`,
        };
      case 400:
      case 404:
      case 422:
        return {
          error: sentence(error) ?? "Check what you filled in and try again.",
        };
      default:
        throw new Error("A shift handover request failed");
    }
  } catch (error) {
    reportError(error, "handover");
    return NO_ANSWER;
  }
}

/**
 * The system's lines for the shift in the form, read again; null when that
 * failed. The form keeps its shift, so what was typed stays. The lines say what the
 * reader may see, so they are read only for `account`, who signs them.
 */
export async function refill(
  account: string,
  shift: { code: string; from: string; owesFrom: string; to: string }
): Promise<NotSent | { lines: HandoverLine[] } | null> {
  const setting = SHIFTS.find(({ code }) => code === shift.code);
  const start = new Date(shift.from);
  const end = new Date(shift.to);
  const owesFrom = new Date(shift.owesFrom);
  const hours = (end.getTime() - start.getTime()) / 3_600_000;
  const owed = (end.getTime() - owesFrom.getTime()) / 3_600_000;
  if (!(setting && hours > 0 && hours <= 16 && owed > 0 && owed <= 24)) {
    return null;
  }
  try {
    const signer = await clientForAccount(account);
    if ("error" in signer) return signer;
    const lines = await fillIn(
      { end, key: setting.key, owesFrom, start, title: setting.title },
      new Date()
    );
    return { lines };
  } catch (error) {
    reportError(error, "handover");
    return null;
  }
}

export async function writeHandover(
  account: string,
  draft: HandoverCreate
): Promise<Outcome> {
  const parsed = handoverCreateSchema.safeParse(draft);
  if (!parsed.success) {
    return { error: "Check what you filled in: a text may be too long." };
  }
  return await send(account, async (request) =>
    aviationmetCreateHandover({
      body: parsed.data,
      ...request,
    })
  );
}

export async function acceptHandover(
  account: string,
  handoverId: string,
  remark: string,
  seenRemovals: number
): Promise<Outcome> {
  if (
    typeof handoverId !== "string" ||
    typeof remark !== "string" ||
    !Number.isSafeInteger(seenRemovals) ||
    seenRemovals < 0
  ) {
    return { error: "Check what you filled in and try again." };
  }
  const body: HandoverAccept = {
    remark: remark.trim() || null,
    seen_removals: seenRemovals,
  };
  return await send(account, async (request) =>
    aviationmetAcceptHandover({
      body,
      ...request,
      path: { handover_id: handoverId },
    })
  );
}

export async function addHandoverCorrection(
  account: string,
  handoverId: string,
  draft: HandoverCorrection
): Promise<Outcome> {
  const parsed = handoverCorrectionSchema.safeParse({
    ...draft,
    text: typeof draft?.text === "string" ? draft.text.trim() : undefined,
  });
  if (typeof handoverId !== "string" || !parsed.success) {
    return { error: "Write a correction of up to 2,000 characters." };
  }
  return await send(
    account,
    (request) =>
      aviationmetAddHandoverCorrection({
        body: parsed.data,
        ...request,
        path: { handover_id: handoverId },
      }),
    true
  );
}

/** Another handover that still holds the words, and the page it is on. */
export interface Elsewhere {
  id: string;
  page: number;
  title: string;
}

export async function removeFromHandover(
  account: string,
  handoverId: string,
  words: string,
  reason: RemovalReason
): Promise<NotSent | { elsewhere: Elsewhere[] }> {
  const parsed = handoverRemovalSchema.safeParse({
    reason,
    words: typeof words === "string" ? words.trim() : words,
  });
  if (typeof handoverId !== "string" || !parsed.success) {
    return { error: "Give at least three letters or digits." };
  }
  let elsewhere: Elsewhere[] = [];
  const outcome = await send(account, async (request) => {
    const answer = await aviationmetRemoveFromHandover({
      body: parsed.data,
      ...request,
      path: { handover_id: handoverId },
    });
    elsewhere = (answer.data?.also_in ?? []).map((place) => ({
      id: place.id,
      page: Math.floor(place.position / HANDOVERS_ON_A_PAGE) + 1,
      title: `${place.shift_title}, ${when(place.period_from)}`,
    }));
    return answer;
  });
  return "error" in outcome ? outcome : { elsewhere };
}
