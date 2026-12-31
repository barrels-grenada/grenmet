import "server-only";

import { NextResponse } from "next/server";
import type { z } from "zod";
import { handleAction } from "@/lib/action-route";
import type { ActionResult } from "@/lib/actions";
import type { PASS_SUBJECT } from "@/lib/passes/pages";
import { passFormPage } from "@/lib/passes/pages";
import { wantsJson } from "@/lib/request-guards";

/** What `components/passes/ask.tsx` shows. */
export interface Answer {
  /** For an answer that is good or bad news; left out for a list. */
  good?: boolean;
  links?: { id: string; words: string }[];
  text: string;
}

/**
 * A question sent by post, with the same guards as a write: the number or the
 * name stays out of the address, and the answer goes to the script that asked.
 */
export const question =
  <S extends z.ZodType, T extends object>(
    schema: S,
    form: keyof typeof PASS_SUBJECT,
    route: string,
    read: (
      token: string,
      slug: string,
      input: z.output<S>
    ) => Promise<T | ActionResult>,
    answer: (found: T, input: z.output<S>) => Answer
  ) =>
  async (
    request: Request,
    { params }: { params: Promise<{ org: string }> }
  ) => {
    const { org } = await params;
    let found: Answer | null = null;
    const response = await handleAction(
      request,
      Promise.resolve({ org }),
      schema,
      form,
      async (token, slug, input) => {
        const result = await read(token, slug, input);
        if ("kind" in result) return result;
        found = answer(result, input);
        return { kind: "ok", message: found.text };
      },
      passFormPage(encodeURIComponent(org), route) ?? undefined
    );
    return found && wantsJson(request)
      ? NextResponse.json(
          { answer: found, kind: "ok" },
          { headers: { "Cache-Control": "no-store" } }
        )
      : response;
  };
