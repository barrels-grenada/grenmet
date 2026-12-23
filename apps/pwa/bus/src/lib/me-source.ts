// Notices and weather warnings for Me. The same calls as Janitor's Me tab; every
// answer must match the generated schema before a screen shows it.

import {
  capGetPublicWarnings,
  capGetPublicWarningsResponseSchema,
  notificationsGetNotifications,
  notificationsGetNotificationsResponseSchema,
} from "@barrelsgd/api-client";
import type { MeNotice, MeWarning } from "@barrelsgd/pwa-kit/components/me-tab";
import type { Outcome } from "@/lib/problems";
import { failed, invalidResponse } from "@/lib/problems";
import type { BusSession } from "@/lib/session";

const REQUEST_TIMEOUT_MS = 15_000;
const NOTICE_COUNT = 10;

const signal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);

export async function loadNotices(
  session: BusSession
): Promise<Outcome<readonly MeNotice[]>> {
  try {
    const { data } = await session.call(() =>
      notificationsGetNotifications({
        query: { size: NOTICE_COUNT },
        signal: signal(),
      })
    );
    const parsed = notificationsGetNotificationsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return {
      ok: true,
      value: parsed.data.data.map(({ body, id, title }) => ({
        body,
        id,
        title,
      })),
    };
  } catch (error) {
    return failed(error, "bus-notices");
  }
}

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
    const { data } = await session.call(() =>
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
