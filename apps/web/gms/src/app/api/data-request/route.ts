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

function signInRequired() {
  return NextResponse.json(
    { ok: false, error: SIGN_IN_REQUIRED, signInRequired: true },
    { status: 401 }
  );
}

/** The signed-in person's access token, or null when there is no live session. */
async function readAccessToken(): Promise<string | null> {
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) {
    return null;
  }
  try {
    const { access_token } = await exchangeSessionForAccessToken(
      config,
      sessionToken
    );
    return access_token;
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

/**
 * Climate data request endpoint. Needs a Barrels account (#4067): the name and
 * email come from the account on the server, not from the form. Validates the
 * body and forwards it to FastAPI's `me`-zone route, which stores it,
 * rate-limits, emails the GMS inbox and confirms to the requester.
 */
export async function POST(request: Request) {
  // A page on another *.barrels.gd host must not send requests as this visitor.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  let accessToken: string | null;
  try {
    accessToken = await readAccessToken();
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
  if (!accessToken) {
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
          Authorization: `Bearer ${accessToken}`,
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
