import "server-only";

import { getRequestOrigin } from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import {
  DRAFT_COOKIES_SECURE,
  DRAFT_MAX_AGE,
  draftCookieNames,
  draftCookies,
  SIGNED_OUT_REASON,
  sentence,
} from "@/lib/draft";
import { env } from "@/lib/env";
import { BodyTooLargeError, readBody } from "@/lib/inputs";
import type { FormKind } from "@/lib/notice";
import {
  FLASH_COOKIE,
  FLASH_MAX_AGE,
  flashValue,
  LOG_START_FLASH_COOKIE,
} from "@/lib/notice";
import { isSameOrigin, signInAfterPost, wantsJson } from "@/lib/request-guards";
import { getSession } from "@/lib/session";

const AFTER_PATH = /[?#]/u;
const TOO_LONG = "That was too long to send.";
const NO_STORE = { "Cache-Control": "no-store" };
const FLASH_ON_SUCCESS = new Set<FormKind>([
  "action",
  "comment",
  "note",
  "reopen",
]);

const STATUS: Record<ActionResult["kind"], number> = {
  ok: 201,
  partial: 207,
  "signed-out": 401,
  "not-found": 404,
  forbidden: 403,
  "other-person": 403,
  "out-of-date": 422,
  "no-log": 409,
  conflict: 409,
  failed: 502,
  unsure: 502,
};

/** 502 only for a fault: monitoring counts it, and a refused form is none. */
function statusOf(result: ActionResult): number {
  return result.kind === "failed" && result.refused ? 422 : STATUS[result.kind];
}

/** As the API or the field check worded it: a draft keeps only listed reasons. */
export function messageOf(result: ActionResult): string {
  if (result.kind === "forbidden" && result.code)
    return "This change needs a fresh two-step check. Open the form with scripts on to enter your authenticator code.";
  if ("message" in result) return result.message;
  if (result.kind === "not-found") return "Organisation not found.";
  return SIGNED_OUT_REASON;
}

export interface Refusal {
  message: string;
  /** What the record says now, when somebody else changed it. */
  now?: { label: string; text: string }[];
  /** What the current writer posted, or null if it was too long or had no matching writer. */
  raw: unknown;
  status: number;
}

function nowOf(result: ActionResult): Refusal["now"] {
  return result.kind === "conflict" ? result.again?.now : undefined;
}

/** The session of a same-origin post by a signed-in person, or the refusal. */
async function admit(request: Request) {
  if (!isSameOrigin(request.headers)) {
    return NextResponse.json(
      { error: "forbidden" },
      { headers: NO_STORE, status: 403 }
    );
  }
  const session = await getSession();
  if (!session) {
    if (!wantsJson(request)) return signInAfterPost(request);
    return NextResponse.json(
      { error: "signed-out" },
      { headers: NO_STORE, status: 401 }
    );
  }
  return session;
}

const OTHER_PERSON: ActionResult = {
  kind: "other-person",
  message:
    "Somebody else signed in on this browser after you opened this page, so nothing was saved. Sign in again as yourself in a new tab, then send this again.",
};

const OUT_OF_DATE: ActionResult = {
  kind: "out-of-date",
  message:
    "This page is out of date, so nothing was saved. Copy your text first, then read the page again and send it.",
};

/** The same refusals on a page of their own, which never shows what was typed. */
const NOT_SHOWN: Partial<Record<ActionResult["kind"], string>> = {
  "other-person":
    "Somebody else signed in on this browser after the page was opened, so nothing was saved. What was typed is not shown here. Sign in again as yourself, go back to the page and enter it again.",
  "out-of-date":
    "This page is out of date, so nothing was saved. What was typed is not shown here. Go back to the page and enter it again.",
};

/**
 * The refusal of a form that the signed-in person did not open
 * (`WriterField`), or of one that does not say who did.
 */
function notOpenedBy(raw: unknown, userId: string): ActionResult | null {
  const { writer } = (raw ?? {}) as { writer?: unknown };
  if (typeof writer !== "string" || writer === "") return OUT_OF_DATE;
  return writer === userId ? null : OTHER_PERSON;
}

interface Outcome {
  invalid: boolean;
  /** What was posted; null when the signed-in person did not open the form. */
  own: unknown;
  result: ActionResult;
  status: number;
}

async function validateAndRun<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  userId: string,
  run: (input: z.output<S>) => Promise<ActionResult>
): Promise<Outcome> {
  const refusal = notOpenedBy(raw, userId);
  if (refusal) {
    return {
      invalid: false,
      own: null,
      result: refusal,
      status: statusOf(refusal),
    };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "Check the form.";
    const result: ActionResult = { kind: "failed", message };
    return { invalid: true, own: raw, result, status: 422 };
  }
  const result = await run(parsed.data);
  return { invalid: false, own: raw, result, status: statusOf(result) };
}

/** The cookie belongs to the page, without its query or fragment. */
const pagePath = (target: string) => target.split(AFTER_PATH, 1)[0] ?? "/";

function scriptTarget(
  result: ActionResult,
  form: FormKind,
  back: string | undefined,
  home: string,
  withFlash: boolean
) {
  if (result.kind !== "ok") return;
  if (result.to) return result.to;
  return withFlash || FLASH_ON_SUCCESS.has(form) ? back || home : undefined;
}

/** The answer to a script. With `to` it also names the page to open next. */
function answerJson(
  request: Request,
  form: FormKind,
  { result, status }: Outcome,
  page: { back?: string; home: string; flash: boolean },
  draft: { about?: string; by: string }
) {
  const next = scriptTarget(result, form, page.back, page.home, page.flash);
  const answer = NextResponse.json(
    {
      kind: result.kind,
      ...(result.kind === "forbidden" && result.code
        ? { code: result.code }
        : {}),
      message: sentence(messageOf(result)),
      ...(result.kind === "conflict" && result.again
        ? { again: result.again }
        : {}),
      ...(next ? { to: next } : {}),
      ...(result.kind === "ok" && result.gone ? { gone: true } : {}),
    },
    { headers: NO_STORE, status }
  );
  if (next && result.kind === "ok") {
    const path = pagePath(next);
    setFlash(answer, request, result.notice ?? "ok", form, path);
    if (draft.about && page.back) {
      keepDraft(answer, request, null, {
        about: draft.about,
        by: draft.by,
        path: page.back === next ? path : pagePath(page.back),
        reason: null,
      });
    }
  }
  return answer;
}

/**
 * The shared shape of the write routes: same-origin only, a signed-in
 * person who opened the form themselves, a size-capped validated body. A script answers JSON; a plain form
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
  keep?: string,
  /**
   * For long or sensitive text: a refused plain post is answered in place, with
   * the reason and what was typed, instead of a redirect that loses it. A done
   * JSON post then also gets the flash cookie, for the page it opens next.
   */
  answerRefused?: (refusal: Refusal) => NextResponse
) {
  const session = await admit(request);
  if (session instanceof NextResponse) return session;
  const json = wantsJson(request);
  const { org } = await params;
  let raw: unknown;
  try {
    raw = await readBody(request);
  } catch (error) {
    if (!(error instanceof BodyTooLargeError)) throw error;
    if (answerRefused && !json) {
      return answerRefused({ message: TOO_LONG, raw: null, status: 413 });
    }
    return tooLarge(request, org, form, json, back);
  }
  const outcome = await validateAndRun(schema, raw, session.userId, (input) =>
    run(session.accessToken, org, input)
  );
  const home = `/${encodeURIComponent(org)}`;
  if (json) {
    return answerJson(
      request,
      form,
      outcome,
      { back, home, flash: Boolean(answerRefused) || keep !== undefined },
      { about: keep, by: session.userId }
    );
  }
  const { invalid, own, result, status } = outcome;
  if (answerRefused && result.kind !== "ok" && result.kind !== "signed-out") {
    return answerRefused({
      message: sentence(NOT_SHOWN[result.kind] ?? messageOf(result)),
      now: nowOf(result),
      // Never show one person's words to another.
      raw: own,
      status,
    });
  }
  const response = answerForm(
    request,
    form,
    invalid ? { kind: "invalid" } : result,
    (result.kind === "ok" && result.to) || back || home
  );
  // Never keep one person's words for another.
  if (keep !== undefined && own !== null) {
    keepDraft(response, request, own, {
      about: keep,
      by: session.userId,
      // `back` is our own path; only the part before the query names the page.
      path: pagePath(back ?? "/"),
      reason: result.kind === "ok" ? null : messageOf(result),
    });
  }
  return response;
}

/** A plain post goes back to its page, or through sign-in if the session ended. */
function answerForm(
  request: Request,
  form: FormKind,
  result: ActionResult | { kind: "invalid" },
  back: string
) {
  const code = result.kind === "ok" ? (result.notice ?? "ok") : result.kind;
  return code === "signed-out"
    ? signInAfterPost(request)
    : redirectBack(request, form, code, back);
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
  response.cookies.set(draftCookieNames(draft.about).marker, marker, {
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
      { kind: "failed", message: TOO_LONG },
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

function setFlash(
  response: NextResponse,
  request: Request,
  code: string,
  form: FormKind,
  path: string
) {
  const cookie = form === "log-start" ? LOG_START_FLASH_COOKIE : FLASH_COOKIE;
  response.cookies.set(cookie, flashValue(code, form), {
    httpOnly: true,
    maxAge: FLASH_MAX_AGE,
    path,
    sameSite: "lax",
    secure: isSecure(request),
  });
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
  setFlash(response, request, code, form, target.pathname);
  response.headers.set("Cache-Control", "no-store");
  return response;
}
