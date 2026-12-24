"use server";

import type { HandoverCreate } from "@barrelsgd/api-client";
import {
  aviationmetAcceptHandover,
  aviationmetCreateHandover,
  handoverCreateSchema,
} from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { reportError } from "@/lib/report-error";
import { signedInClient } from "../_components/home-loaders";
import { loadOrganisation } from "../_components/shift-loaders";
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
