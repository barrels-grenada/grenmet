export type {
  EffectiveAccess,
  SessionAccessTokenResponse,
  SessionLoginResponse,
  SessionPublic,
  SessionStatePublic as SessionState,
  SessionUserPublic,
  Token,
  UserPublic,
} from "@barrelsgd/api-client";

import type { Message, ValidationErrorItem } from "@barrelsgd/api-client";

export type { ValidationErrorItem } from "@barrelsgd/api-client";

export interface AuthConfig {
  appName: string;
  authApiBaseUrl: string;
  authApiPrefix: string;
  /**
   * Max time (ms) a server-side auth-API request may block before it is
   * aborted. Guards against a cold/slow/unreachable backend hanging an SSR
   * render indefinitely. Optional — defaults to DEFAULT_AUTH_API_TIMEOUT_MS.
   */
  authApiTimeoutMs?: number;
  authAppUrl: string;
  sessionCookieName: string;
  /**
   * Shared secret the API checks before it honours X-Visitor-IP (the real
   * visitor, for mail-sending limits). Unset: no visitor address is forwarded.
   */
  trustedWebSecret?: string;
  /** Trusted proxies in front of this web host (x-forwarded-for counted from the right). */
  visitorProxyHops?: number;
}

export type MessageResponse = Message;

export class AuthApiError extends Error {
  status: number;
  /** The API's one-line reason. For a 422 this is often just "Validation error". */
  detail: string;
  /**
   * Field-level problems of a 422 (`type`, `loc`, `msg`), as the API lists
   * them. Empty when the API sent none, so callers must not assume one.
   */
  errors: ValidationErrorItem[];
  /**
   * The API's machine-readable reason, when the error body has one (for
   * example `step_up_required` on a 403). Undefined otherwise; never parse
   * `detail` to find it.
   */
  code: string | undefined;
  /**
   * The parsed JSON error body, when the response had one. Untrusted: a
   * caller that reads extra fields (such as roster rule `violations`) must
   * validate them. Undefined for a non-JSON body.
   */
  body: unknown;
  retryAfter?: string;

  constructor(
    status: number,
    detail: string,
    errors: ValidationErrorItem[] = [],
    code?: string,
    body?: unknown
  ) {
    super(detail);
    this.name = "AuthApiError";
    this.status = status;
    this.detail = detail;
    this.errors = errors;
    this.code = code;
    this.body = body;
  }
}

export function isAuthApiError(error: unknown): error is AuthApiError {
  return error instanceof AuthApiError;
}
