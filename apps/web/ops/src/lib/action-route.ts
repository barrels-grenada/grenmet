import "server-only";

import { NextResponse } from "next/server";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { readBody, wantsJson } from "@/lib/inputs";
import { isSameOrigin } from "@/lib/request-guards";
import { getSession } from "@/lib/session";

const NO_STORE = { "Cache-Control": "no-store" };

const STATUS: Record<ActionResult["kind"], number> = {
  ok: 201,
  partial: 207,
  "signed-out": 401,
  "not-found": 404,
  forbidden: 403,
  "no-log": 409,
  failed: 502,
};

function messageOf(result: ActionResult): string {
  if ("message" in result) return result.message;
  if (result.kind === "not-found") return "Organisation not found.";
  return "Your session ended. Sign in again.";
}

/**
 * The shared shape of the two write routes: same-origin only, a signed-in
 * person, a validated body. A script answers JSON; a plain form post (scripts
 * off) gets a redirect back to the Now view with the outcome in the address.
 */
export async function handleAction<S extends z.ZodType>(
  request: Request,
  params: Promise<{ org: string }>,
  schema: S,
  form: "entry" | "incident",
  run: (
    accessToken: string,
    org: string,
    input: z.output<S>
  ) => Promise<ActionResult>
) {
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json(
      { error: "forbidden" },
      { headers: NO_STORE, status: 403 }
    );
  }
  const session = await getSession();
  if (!session) {
    return NextResponse.json(
      { error: "signed-out" },
      { headers: NO_STORE, status: 401 }
    );
  }
  const { org } = await params;
  const json = wantsJson(request);
  const parsed = schema.safeParse(await readBody(request));
  const result: ActionResult = parsed.success
    ? await run(session.accessToken, org, parsed.data)
    : {
        kind: "failed",
        message: parsed.error.issues[0]?.message ?? "Check the form.",
      };
  const invalid = !parsed.success;
  if (json) {
    return NextResponse.json(
      { kind: result.kind, message: messageOf(result) },
      { headers: NO_STORE, status: invalid ? 422 : STATUS[result.kind] }
    );
  }
  const target = new URL(`/${encodeURIComponent(org)}`, request.url);
  // Fixed codes only: the page words them, so the address cannot carry text.
  target.searchParams.set("result", invalid ? "invalid" : result.kind);
  target.searchParams.set("form", form);
  return NextResponse.redirect(target, 303);
}
