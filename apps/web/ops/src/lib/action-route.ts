import "server-only";

import { getRequestOrigin } from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import {
  DRAFT_COOKIES_SECURE,
  DRAFT_MAX_AGE,
  DRAFT_PATH_COOKIE,
  draftCookies,
  SIGNED_OUT_REASON,
} from "@/lib/draft";
import { env } from "@/lib/env";
import { BodyTooLargeError, readBody } from "@/lib/inputs";
import type { FormKind } from "@/lib/notice";
import { FLASH_COOKIE, FLASH_MAX_AGE, flashValue } from "@/lib/notice";
import { isSameOrigin, signInAfterPost, wantsJson } from "@/lib/request-guards";
import { getSession } from "@/lib/session";

const AFTER_PATH = /[?#]/u;
const NO_STORE = { "Cache-Control": "no-store" };

const STATUS: Record<ActionResult["kind"], number> = {
  ok: 201,
  partial: 207,
  "signed-out": 401,
  "not-found": 404,
  forbidden: 403,
  "no-log": 409,
  conflict: 409,
  failed: 502,
};

export function messageOf(result: ActionResult): string {
  if ("message" in result) return result.message;
  if (result.kind === "not-found") return "Organisation not found.";
  return SIGNED_OUT_REASON;
}

/**
 * The shared shape of the write routes: same-origin only, a signed-in
 * person, a size-capped validated body. A script answers JSON; a plain form
 * post (scripts off) gets a redirect back to its page and a short-lived
 * flash cookie with the outcome, so a link alone can never show a notice.
 */
export async function handleAction<S extends z.ZodType>(
  request: Request,
  params: Promise<{ org: string }>,
  schema: S,
  form: FormKind,
  run: (
    accessToken: string,
    org: string,
    input: z.output<S>
  ) => Promise<ActionResult>,
  /** Where a plain form post returns to (already encoded); the Now view by default. */
  back?: string,
  /** Set to what the form is about to keep a refused plain post's fields. */
  keep?: string
) {
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json(
      { error: "forbidden" },
      { headers: NO_STORE, status: 403 }
    );
  }
  const session = await getSession();
  const json = wantsJson(request);
  if (!session) {
    if (!json) return signInAfterPost(request);
    return NextResponse.json(
      { error: "signed-out" },
      { headers: NO_STORE, status: 401 }
    );
  }
  const { org } = await params;
  let raw: unknown;
  try {
    raw = await readBody(request);
  } catch (error) {
    if (!(error instanceof BodyTooLargeError)) throw error;
    return tooLarge(request, org, form, json, back);
  }
  const parsed = schema.safeParse(raw);
  const result: ActionResult = parsed.success
    ? await run(session.accessToken, org, parsed.data)
    : {
        kind: "failed",
        message: parsed.error.issues[0]?.message ?? "Check the form.",
      };
  const invalid = !parsed.success;
  const to = result.kind === "ok" ? result.to : undefined;
  if (json) {
    return NextResponse.json(
      { kind: result.kind, message: messageOf(result), to },
      { headers: NO_STORE, status: invalid ? 422 : STATUS[result.kind] }
    );
  }
  const response = answerForm(
    request,
    form,
    invalid ? { kind: "invalid" } : result,
    to ?? back ?? `/${encodeURIComponent(org)}`
  );
  if (keep !== undefined) {
    keepDraft(response, request, raw, {
      about: keep,
      by: session.userId,
      // `back` is our own path; only the part before the query names the page.
      path: (back ?? "/").split(AFTER_PATH, 1)[0] ?? "/",
      reason: result.kind === "ok" ? null : messageOf(result),
    });
  }
  return response;
}

/** A plain post goes back to its page, or through sign-in if the session ended. */
function answerForm(
  request: Request,
  form: FormKind,
  { kind }: { kind: ActionResult["kind"] | "invalid" },
  back: string
) {
  return kind === "signed-out"
    ? signInAfterPost(request)
    : redirectBack(request, form, kind, back);
}

/** Keeps what was typed when the post was refused; clears it once it went in. */
function keepDraft(
  response: NextResponse,
  request: Request,
  raw: unknown,
  draft: { about: string; by: string; path: string; reason: string | null }
) {
  const options = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: DRAFT_COOKIES_SECURE || isSecure(request),
  };
  const fields = Object.fromEntries(
    Object.entries((raw ?? {}) as Record<string, unknown>).filter(
      (field): field is [string, string] => typeof field[1] === "string"
    )
  );
  for (const [name, value] of draftCookies({
    about: draft.about,
    by: draft.by,
    fields,
    reason: draft.reason ?? "",
  })) {
    const kept = draft.reason === null ? "" : value;
    response.cookies.set(name, kept, {
      ...options,
      maxAge: kept ? DRAFT_MAX_AGE : 0,
      path: draft.path,
    });
  }
  const marker = draft.reason === null ? "" : draft.path;
  response.cookies.set(DRAFT_PATH_COOKIE, marker, {
    ...options,
    maxAge: marker ? DRAFT_MAX_AGE : 0,
    path: "/",
  });
}

function tooLarge(
  request: Request,
  org: string,
  form: FormKind,
  json: boolean,
  back?: string
) {
  if (json) {
    return NextResponse.json(
      { kind: "failed", message: "That was too long to send." },
      { headers: NO_STORE, status: 413 }
    );
  }
  return redirectBack(
    request,
    form,
    "too-large",
    back ?? `/${encodeURIComponent(org)}`
  );
}

/** Secure in production and on any https request; only plain-http local development gets a non-Secure cookie. The visitor-sent X-Forwarded-Proto is never consulted. */
function isSecure(request: Request): boolean {
  return (
    env.NODE_ENV === "production" || new URL(request.url).protocol === "https:"
  );
}

/** 303 back to the page the form is on; the outcome rides in a flash cookie, not the address. */
function redirectBack(
  request: Request,
  form: FormKind,
  code: string,
  back: string
) {
  const target = new URL(back, getRequestOrigin(request.headers));
  const response = NextResponse.redirect(target, 303);
  response.cookies.set(FLASH_COOKIE, flashValue(code, form), {
    httpOnly: true,
    maxAge: FLASH_MAX_AGE,
    path: target.pathname,
    sameSite: "lax",
    secure: isSecure(request),
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
