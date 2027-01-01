import {
  contactSendMyDataRequest,
  createClient,
  ResponseError,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import {
  exchangeSessionForAccessToken,
  isSameOrigin,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { dataRequestSchema } from "@/lib/data-request";
import { env } from "@/lib/env";
import { readJsonBody } from "@/lib/read-json-body";
import { reportError } from "@/lib/report-error";
import { visitorHeaders } from "@/lib/visitor-headers";

/** Longest text fields add up to about 2.7k characters; escapes can widen that. */
const MAX_BODY_BYTES = 32 * 1024;

const SIGN_IN_REQUIRED = "Sign in with your Barrels account to request data.";

/** The form shows this beside what the person wrote, so nothing they typed is lost. */
const OTHER_ACCOUNT =
  "Nothing was sent: another account is signed in here now. Copy what you want to keep, then reload the page to see whose.";

function signInRequired() {
  return NextResponse.json(
    { ok: false, error: SIGN_IN_REQUIRED, signInRequired: true },
    { status: 401 }
  );
}

/** The signed-in person's id and access token, or null when there is no live session. */
async function readSignedIn(): Promise<{
  accessToken: string;
  account: string;
} | null> {
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) {
    return null;
  }
  try {
    const { access_token, user } = await exchangeSessionForAccessToken(
      config,
      sessionToken
    );
    return { accessToken: access_token, account: user.id };
  } catch (error) {
    if (
      isAuthApiError(error) &&
      (error.status === 401 || error.status === 403)
    ) {
      return null;
    }
    throw error;
  }
}

/** A page from before the form named its account: nobody can say whose text it holds. */
const OLD_PAGE =
  "Nothing was sent: this page was opened before an update. Copy what you want to keep, then reload the page.";

/** The account the form was drawn for; null for a page from before it was sent along. */
function accountOfForm(body: unknown): string | null {
  const account =
    typeof body === "object" && body && "account" in body ? body.account : null;
  return typeof account === "string" && account ? account : null;
}

/**
 * Climate data request endpoint. Needs a Barrels account (#4067): the name and
 * email come from the account on the server, not from the form. The form only says
 * which account it showed: 409 when it names none or another one is signed in now. Validates the
 * body and forwards it to FastAPI's `me`-zone route, which stores it,
 * rate-limits, emails the GMS inbox and confirms to the requester.
 */
export async function POST(request: Request) {
  // A page on another *.barrels.gd host must not send requests as this visitor.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  let signedIn: Awaited<ReturnType<typeof readSignedIn>>;
  try {
    signedIn = await readSignedIn();
  } catch (error) {
    reportError(error, "gms-data-request-session");
    return NextResponse.json(
      {
        ok: false,
        error: "We could not check your sign-in. Please try again later.",
      },
      { status: 502 }
    );
  }
  if (!signedIn) {
    return signInRequired();
  }

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) {
    return read.response;
  }
  const body = read.body;
  const parsed = dataRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid input." },
      { status: 400 }
    );
  }
  const shown = accountOfForm(body);
  if (shown !== signedIn.account) {
    return NextResponse.json(
      { ok: false, error: shown ? OTHER_ACCOUNT : OLD_PAGE },
      { status: 409 }
    );
  }
  const data = parsed.data;

  try {
    await contactSendMyDataRequest({
      client: createClient({
        baseURL: env.AUTH_API_URL,
        // The visitor address keys FastAPI's 5/min limit per visitor, not per server.
        headers: {
          ...visitorHeaders(
            request.headers,
            env.TRUSTED_WEB_SECRET,
            env.VISITOR_IP_PROXY_HOPS
          ),
          Authorization: `Bearer ${signedIn.accessToken}`,
        },
      }),
      body: {
        organisation: data.organisation,
        purpose: data.purpose,
        parameters: data.parameters,
        stations: data.stations,
        period_start: data.periodStart,
        period_end: data.periodEnd,
        data_format: data.dataFormat,
        intended_use: data.intendedUse,
        consent: data.consent,
      },
    }).unwrap();
  } catch (error) {
    if (error instanceof ResponseError && error.status === 401) {
      return signInRequired();
    }
    if (error instanceof ResponseError && error.status === 429) {
      return NextResponse.json(
        { ok: false, error: "Too many requests. Please try again shortly." },
        { status: 429 }
      );
    }
    reportError(error, "gms-data-request-route");
    return NextResponse.json(
      {
        ok: false,
        error: "We could not send your request. Please try again later.",
      },
      { status: 502 }
    );
  }
  return NextResponse.json({ ok: true }, { status: 202 });
}
