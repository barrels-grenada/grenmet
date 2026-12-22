import "server-only";

import { validationErrorItemSchema } from "@barrelsgd/api-client";
import { cookies, headers } from "next/headers";
import type { NextResponse } from "next/server";
import type { AuthConfig, ValidationErrorItem } from "../types";
import { AuthApiError } from "../types";
import { isProductionRuntime } from "./env";
import { hostCookieName, sessionTokenFrom } from "./session-cookie";
import { addressHeaders, visitorAddressFromHeaders } from "./visitor-forward";

interface AuthApiErrorPayload {
  detail?: unknown;
  errors?: unknown;
}

interface ResponseParser<T> {
  parse: (payload: unknown) => T;
}

/** Default cap on how long an auth-API request may block before aborting. */
const DEFAULT_AUTH_API_TIMEOUT_MS = 10_000;

/** A trailing full stop, dropped before joining validation messages. */
const TRAILING_FULL_STOP = /\.$/u;

/** How many validation messages a joined sentence keeps. */
const MAX_VALIDATION_MESSAGES = 3;

/**
 * `AbortSignal.timeout` aborts with a DOMException whose `name` is
 * "TimeoutError". Detected structurally so this stays independent of the
 * DOMException lib typing.
 */
function isTimeoutError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "TimeoutError"
  );
}

/**
 * Fetch the auth API with a bounded timeout. A cold/slow/unreachable backend
 * must fail fast rather than hang the request (e.g. the admin SSR session
 * exchange). On timeout this throws a plain Error — deliberately *not* an
 * AuthApiError — so callers route it through their existing "auth service
 * unavailable / retry" branch instead of mistaking it for an expired session.
 */
async function fetchAuthApi(
  config: AuthConfig,
  url: string,
  init: RequestInit
): Promise<Response> {
  const timeoutMs = config.authApiTimeoutMs ?? DEFAULT_AUTH_API_TIMEOUT_MS;
  try {
    return await fetch(url, {
      ...init,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new Error(`Auth API did not respond within ${timeoutMs}ms: ${url}`);
    }
    throw error;
  }
}

function buildCookieOptions(expires?: Date) {
  // Host-only: every app keeps its own session cookie (ADR-0017).
  return {
    ...(expires ? { expires } : {}),
    httpOnly: true,
    path: "/",
    sameSite: "lax" as const,
    secure: isProductionRuntime(),
  };
}

/** Expired under both names (production), so neither outlives a sign-out. */
function expiredSessionCookies(config: AuthConfig) {
  const names = new Set([
    hostCookieName(config.sessionCookieName),
    config.sessionCookieName,
  ]);
  return [...names].map((name) => ({
    name,
    options: { ...buildCookieOptions(new Date(0)), maxAge: 0 },
  }));
}

/** The bare name once the `__Host-` cookie is written; none in development. */
function bareCookies(config: AuthConfig) {
  const host = hostCookieName(config.sessionCookieName);
  return expiredSessionCookies(config).filter(({ name }) => name !== host);
}

export function writeSessionCookieOnResponse(
  config: AuthConfig,
  response: NextResponse,
  sessionToken: string,
  sessionExpiresAt: string
): void {
  response.cookies.set(
    hostCookieName(config.sessionCookieName),
    sessionToken,
    buildCookieOptions(new Date(sessionExpiresAt))
  );
  for (const { name, options } of bareCookies(config)) {
    response.cookies.set(name, "", options);
  }
}

export function clearSessionCookieOnResponse(
  config: AuthConfig,
  response: NextResponse
): void {
  for (const { name, options } of expiredSessionCookies(config)) {
    response.cookies.set(name, "", options);
  }
}

export async function readSessionCookie(
  config: AuthConfig
): Promise<string | null> {
  const cookieStore = await cookies();
  return sessionTokenFrom(cookieStore, config.sessionCookieName) ?? null;
}

export async function writeSessionCookie(
  config: AuthConfig,
  sessionToken: string,
  sessionExpiresAt: string
): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(
    hostCookieName(config.sessionCookieName),
    sessionToken,
    buildCookieOptions(new Date(sessionExpiresAt))
  );
  for (const { name, options } of bareCookies(config)) {
    cookieStore.set(name, "", options);
  }
}

export async function clearSessionCookie(config: AuthConfig): Promise<void> {
  const cookieStore = await cookies();
  for (const { name, options } of expiredSessionCookies(config)) {
    cookieStore.set(name, "", options);
  }
}

async function getForwardHeaders(config: AuthConfig): Promise<Headers> {
  const incomingHeaders = await headers();
  const forwardedHeaders = new Headers({
    accept: "application/json",
  });
  // The API rate-limits mail-sending routes on the visitor, not on this host,
  // but only when the shared secret is presented alongside the address.
  if (config.trustedWebSecret) {
    const visitor = visitorAddressFromHeaders(
      incomingHeaders,
      config.visitorProxyHops ?? 1
    );
    if (visitor) {
      forwardedHeaders.set("x-visitor-ip", visitor);
      forwardedHeaders.set("x-visitor-secret", config.trustedWebSecret);
    }
  }

  for (const headerName of ["user-agent", "x-request-id"]) {
    const headerValue = incomingHeaders.get(headerName);
    if (headerValue) {
      forwardedHeaders.set(headerName, headerValue);
    }
  }
  for (const [name, value] of Object.entries(addressHeaders(incomingHeaders))) {
    forwardedHeaders.set(name, value);
  }

  return forwardedHeaders;
}

function buildRequestHeaders(
  requestHeaders: Headers,
  hasBody: boolean
): Headers {
  if (!hasBody) return requestHeaders;

  return new Headers({
    ...Object.fromEntries(requestHeaders.entries()),
    "content-type": "application/json",
  });
}

/**
 * A FastAPI validation error (422) has `detail` as a list of `{ msg }` items.
 * Join their messages into one sentence; null when there is no message to use.
 */
function sentenceFromValidationErrors(detail: unknown): string | null {
  if (!Array.isArray(detail)) return null;
  const messages = detail.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null || !("msg" in item)) {
      return [];
    }
    const { msg } = item;
    if (typeof msg !== "string" || !msg.trim()) return [];
    return [msg.trim().replace(TRAILING_FULL_STOP, "")];
  });
  // Messages carry no field name, so repeats say nothing new ("Field required.
  // Field required."). Keep each once, and only the first few.
  const unique = [...new Set(messages)].slice(0, MAX_VALIDATION_MESSAGES);
  return unique.length > 0 ? `${unique.join(". ")}.` : null;
}

/**
 * Keeps only the items that match the generated `ValidationErrorItem` shape.
 * Anything else the API sends is dropped rather than trusted.
 */
function readValidationErrors(value: unknown): ValidationErrorItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const parsed = validationErrorItemSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

interface AuthApiErrorBody {
  /** The parsed JSON error body, when there was one. Callers validate what they read. */
  body?: unknown;
  code: string | undefined;
  detail: string;
  errors: ValidationErrorItem[];
}

/** The API's `code` string when the body carries one; nothing else is trusted. */
function readErrorCode(payload: AuthApiErrorPayload & { code?: unknown }) {
  return typeof payload.code === "string" && payload.code.trim()
    ? payload.code.trim()
    : undefined;
}

async function readErrorBody(
  response: Response,
  fallbackMessage: string
): Promise<AuthApiErrorBody> {
  const clonedResponse = response.clone();
  const contentType = response.headers.get("content-type") ?? "";

  if (contentType.includes("application/json")) {
    try {
      const payload = (await response.json()) as AuthApiErrorPayload & {
        code?: unknown;
      };
      // The documented 422 envelope has a string `detail` ("Validation error")
      // plus `errors`. The field messages travel on `errors`, so callers can
      // show them; `detail` keeps its one-line meaning for existing callers.
      const errors = readValidationErrors(payload.errors);
      const code = readErrorCode(payload);
      if (typeof payload.detail === "string" && payload.detail.trim()) {
        return { body: payload, code, detail: payload.detail, errors };
      }
      const sentence = sentenceFromValidationErrors(
        Array.isArray(payload.detail) ? payload.detail : payload.errors
      );
      if (sentence) return { body: payload, code, detail: sentence, errors };
    } catch {
      // Fall back to raw text below.
    }
  }

  const detail = await clonedResponse.text();
  return { code: undefined, detail: detail || fallbackMessage, errors: [] };
}

/**
 * Like authApiFetch but sends application/x-www-form-urlencoded body.
 * Used for OAuth2 /auth/token which requires form encoding.
 */
export async function authApiFormFetch<T>(
  config: AuthConfig,
  path: string,
  formFields: Record<string, string>,
  parser: ResponseParser<T>,
  init: Omit<RequestInit, "body" | "headers" | "method"> = {}
): Promise<T> {
  const requestHeaders = await getForwardHeaders(config);
  requestHeaders.set("content-type", "application/x-www-form-urlencoded");

  const response = await fetchAuthApi(
    config,
    `${config.authApiBaseUrl}${config.authApiPrefix}${path}`,
    {
      ...init,
      method: "POST",
      body: new URLSearchParams(formFields).toString(),
      headers: requestHeaders,
    }
  );

  if (!response.ok) {
    const fallbackMessage = `Auth request failed (${response.status})`;
    const { body, code, detail, errors } = await readErrorBody(
      response,
      fallbackMessage
    );
    throw new AuthApiError(response.status, detail, errors, code, body);
  }

  return parser.parse(await response.json());
}

export async function authApiFetchResponse(
  config: AuthConfig,
  path: string,
  init: Omit<RequestInit, "body" | "headers"> & {
    body?: unknown;
    accessToken?: string;
    /** Sent as the `Idempotency-Key` header (ADR-0026) so a retry is safe. */
    idempotencyKey?: string;
    /**
     * A poll nobody is looking at: sent as `X-Background-Request: 1`, so the request
     * does not count as activity for the session's idle timeout (#2915).
     */
    background?: boolean;
  } = {}
): Promise<Response> {
  const requestHeaders = await getForwardHeaders(config);
  const { accessToken, idempotencyKey, background, ...requestInit } = init;
  if (background) requestHeaders.set("x-background-request", "1");
  if (accessToken) requestHeaders.set("authorization", `Bearer ${accessToken}`);
  if (idempotencyKey) requestHeaders.set("idempotency-key", idempotencyKey);
  const hasBody = init.body !== undefined;
  const response = await fetchAuthApi(
    config,
    `${config.authApiBaseUrl}${config.authApiPrefix}${path}`,
    {
      ...requestInit,
      body: hasBody ? JSON.stringify(init.body) : undefined,
      headers: buildRequestHeaders(requestHeaders, hasBody),
    }
  );

  if (!response.ok) {
    const fallbackMessage = `Auth request failed (${response.status})`;
    const { body, code, detail, errors } = await readErrorBody(
      response,
      fallbackMessage
    );
    throw new AuthApiError(response.status, detail, errors, code, body);
  }

  return response;
}

export async function authApiFetch<T>(
  config: AuthConfig,
  path: string,
  parser: ResponseParser<T>,
  init: Omit<RequestInit, "body" | "headers"> & {
    body?: unknown;
    accessToken?: string;
    /** Sent as the `Idempotency-Key` header (ADR-0026) so a retry is safe. */
    idempotencyKey?: string;
    /** See `authApiFetchResponse`. */
    background?: boolean;
  } = {}
): Promise<T> {
  const response = await authApiFetchResponse(config, path, init);
  return parser.parse(await response.json());
}
