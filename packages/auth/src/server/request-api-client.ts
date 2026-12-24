import "server-only";

import { createFetch, toRequestInit } from "@barrelsgd/api-client";
import type { AuthConfig } from "../types";
import {
  authApiErrorFrom,
  fetchAuthApi,
  getForwardHeaders,
} from "./auth-api-fetch";

/** The prefix written into every generated operation. */
const GENERATED_PREFIX = "/api/v1/";
const TRAILING_SLASH = /\/$/u;

/** What belongs to one request, and to no other. */
export interface ApiRequest {
  accessToken?: string;
  /** A poll nobody is looking at; does not count as session activity (#2915). */
  background?: boolean;
  /** Sent as the `Idempotency-Key` header (ADR-0026) so a retry is safe. */
  idempotencyKey?: string;
  /** Sent as `X-Barrels-Organisation`. */
  organisationId?: string;
  /** Overrides the config's `authApiTimeoutMs`. */
  timeoutMs?: number;
}

/**
 * A generated client for one incoming request: the same headers, timeout and
 * `AuthApiError` as `authApiFetch`. Pass it to an operation as `client`, with
 * `validator: { response: schema }` to check the answer with Zod.
 *
 * Every call builds a new client that takes nothing from the shared one, so a
 * session's token cannot reach another request. Never keep it in a variable
 * that outlives the request.
 */
export async function requestApiClient(
  config: AuthConfig,
  request: ApiRequest = {}
) {
  const { accessToken, background, idempotencyKey, organisationId } = request;
  const headers = await getForwardHeaders(config);
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  if (background) headers.set("x-background-request", "1");
  if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
  if (organisationId) headers.set("x-barrels-organisation", organisationId);
  const baseURL = config.authApiBaseUrl.replace(TRAILING_SLASH, "");

  return createFetch({
    baseURL,
    headers: Object.fromEntries(headers),
    transport: async (resolved) => {
      const url = resolved.url.replace(
        `${baseURL}${GENERATED_PREFIX}`,
        `${baseURL}${config.authApiPrefix}/`
      );
      const response = await fetchAuthApi(
        config,
        url,
        toRequestInit(resolved),
        request.timeoutMs
      );
      if (!response.ok) throw await authApiErrorFrom(response);
      return response;
    },
  });
}
