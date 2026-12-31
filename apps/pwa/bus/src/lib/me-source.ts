// The weather warnings for Me; the answer must match the generated schema before
// a screen shows it.

import {
  capGetPublicWarnings,
  capGetPublicWarningsResponseSchema,
} from "@barrelsgd/api-client";
import type { MeWarning } from "@barrelsgd/pwa-kit/components/me-tab";
import { sideCall } from "@barrelsgd/pwa-kit/lib/side-call";
import type { Outcome } from "@/lib/problems";
import { failed, invalidResponse } from "@/lib/problems";
import type { BusSession } from "@/lib/session";

const REQUEST_TIMEOUT_MS = 15_000;

const signal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);

/** A drill is labelled; a message that is not for the public is left out. */
const STATUS_LABEL: Partial<Record<string, string>> = {
  Actual: "",
  Exercise: "Exercise: ",
  Test: "Test: ",
};

export async function loadWarnings(
  session: BusSession
): Promise<Outcome<readonly MeWarning[]>> {
  try {
    const { data } = await sideCall(session, () =>
      capGetPublicWarnings({ signal: signal() })
    );
    const parsed = capGetPublicWarningsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return {
      ok: true,
      value: parsed.data.groups
        .flatMap((group) => group.alerts)
        .flatMap((alert) => {
          const prefix = STATUS_LABEL[alert.status];
          return prefix === undefined
            ? []
            : [
                {
                  detail:
                    alert.areas.length > 0
                      ? `${alert.headline} (${alert.areas.join(", ")})`
                      : alert.headline,
                  id: alert.identifier,
                  title: `${prefix}${alert.event}`,
                },
              ];
        }),
    };
  } catch (error) {
    return failed(error, "bus-warnings");
  }
}
