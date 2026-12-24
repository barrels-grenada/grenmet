"use server";

import type {
  HandoverCreate,
  HandoverLine,
  RemovalReason,
} from "@barrelsgd/api-client";
import {
  aviationmetAcceptHandover,
  aviationmetCreateHandover,
  aviationmetRemoveFromHandover,
  handoverCreateSchema,
  handoverRemovalSchema,
} from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { reportError } from "@/lib/report-error";
import { SHIFTS } from "@/lib/shift/duties";
import { HANDOVERS_ON_A_PAGE } from "@/lib/shift/handover";
import { signedInClient } from "../_components/home-loaders";
import { loadOrganisation } from "../_components/shift-loaders";
import { fillIn } from "./fill-in";
import { when } from "./handover-view";
import { NO_ANSWER } from "./no-answer";

export type Outcome = { error: string } | { ok: true };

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

async function send(
  ask: (organisationId: string) => Promise<Answer>
): Promise<Outcome> {
  try {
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
    const { data, error, response } = await ask(mine.data);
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
 * failed. The form keeps its shift, so what was typed stays.
 */
export async function refill(shift: {
  code: string;
  from: string;
  to: string;
}): Promise<HandoverLine[] | null> {
  const setting = SHIFTS.find(({ code }) => code === shift.code);
  const start = new Date(shift.from);
  const end = new Date(shift.to);
  const hours = (end.getTime() - start.getTime()) / 3_600_000;
  if (!(setting && hours > 0 && hours <= 16)) return null;
  try {
    return await fillIn(
      { end, key: setting.key, start, title: setting.title },
      new Date()
    );
  } catch (error) {
    reportError(error, "handover");
    return null;
  }
}

export async function writeHandover(draft: HandoverCreate): Promise<Outcome> {
  const parsed = handoverCreateSchema.safeParse(draft);
  if (!parsed.success) {
    return { error: "Check what you filled in: a text may be too long." };
  }
  return await send(async (organisationId) =>
    aviationmetCreateHandover({
      body: parsed.data,
      client: await signedInClient(),
      headers: { "X-Barrels-Organisation": organisationId },
      throwOnError: false,
    })
  );
}

export async function acceptHandover(
  handoverId: string,
  remark: string
): Promise<Outcome> {
  if (typeof handoverId !== "string" || typeof remark !== "string") {
    return { error: "Check what you filled in and try again." };
  }
  return await send(async (organisationId) =>
    aviationmetAcceptHandover({
      body: { remark: remark.trim() || null },
      client: await signedInClient(),
      headers: { "X-Barrels-Organisation": organisationId },
      path: { handover_id: handoverId },
      throwOnError: false,
    })
  );
}

/** Another handover that still holds the words, and the page it is on. */
export interface Elsewhere {
  id: string;
  page: number;
  title: string;
}

export async function removeFromHandover(
  handoverId: string,
  words: string,
  reason: RemovalReason
): Promise<{ error: string } | { elsewhere: Elsewhere[] }> {
  const parsed = handoverRemovalSchema.safeParse({
    reason,
    words: typeof words === "string" ? words.trim() : words,
  });
  if (typeof handoverId !== "string" || !parsed.success) {
    return { error: "Give at least three letters or digits." };
  }
  let elsewhere: Elsewhere[] = [];
  const outcome = await send(async (organisationId) => {
    const answer = await aviationmetRemoveFromHandover({
      body: parsed.data,
      client: await signedInClient(),
      headers: { "X-Barrels-Organisation": organisationId },
      path: { handover_id: handoverId },
      throwOnError: false,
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
