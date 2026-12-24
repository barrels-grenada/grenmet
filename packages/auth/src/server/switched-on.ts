import "server-only";

import {
  featureEvaluatePublic,
  featureFlagEvaluationSchema,
} from "@barrelsgd/api-client";
import type { AuthConfig } from "../types";
import { requestApiClient } from "./request-api-client";

/** A menu must not wait long for an entry that may not even be there. */
const TIMEOUT_MS = 1500;

/**
 * Which of these release switches are on here (`releases.py` in the API's
 * `feature_flags`; docs/agents/landing-switched-off.md). Only a hint for menus and
 * panels: the API refuses the routes of a feature that is off.
 *
 * Never rejects. An error is reported and reads as off, and so does a key that the
 * API doesn't know. No keys, no request. At most 20 keys.
 */
export async function switchedOn(
  config: AuthConfig,
  keys: readonly string[],
  report: (error: unknown) => void
): Promise<ReadonlySet<string>> {
  if (keys.length === 0) return new Set();
  try {
    const { data } = await featureEvaluatePublic({
      client: await requestApiClient(config, {
        background: true,
        timeoutMs: TIMEOUT_MS,
      }),
      query: { keys: [...new Set(keys)].join(",") },
      validator: { response: featureFlagEvaluationSchema },
    });
    return new Set(keys.filter((key) => data.flags[key] === true));
  } catch (error) {
    report(error);
    return new Set();
  }
}
