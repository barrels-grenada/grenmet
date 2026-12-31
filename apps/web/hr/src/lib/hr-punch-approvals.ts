import "server-only";

import type { ClockPunchPendingPublic } from "@barrelsgd/api-client";
import {
  hrApproveClockPunch,
  hrApproveClockPunchStatus200Schema,
  hrListPendingClockPunches,
  hrListPendingClockPunchesStatus200Schema,
  hrRejectClockPunch,
  hrRejectClockPunchStatus200Schema,
} from "@barrelsgd/api-client";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";

/** The most the API gives in one call. */
const PAGE = 200;

export interface WaitingPunches {
  /** Punches of another organisation. */
  elsewhere: number;
  punches: ClockPunchPendingPublic[];
}

/**
 * Phone punches the person may decide (`GET /hr/attendance/clock-punches/pending`),
 * oldest first as the API gives them. The list spans every organisation, so it is
 * narrowed to this one; the rest is counted, never named.
 */
export async function loadWaitingPunches(
  accessToken: string,
  organisationId: string
): Promise<HrLoad<WaitingPunches>> {
  const pending = await loadHr(
    "hr-punch-approvals",
    accessToken,
    async (client) => {
      const punches: ClockPunchPendingPublic[] = [];
      while (true) {
        const page = hrListPendingClockPunchesStatus200Schema.parse(
          await hrListPendingClockPunches({
            client,
            query: { limit: PAGE, offset: punches.length },
          }).unwrap()
        );
        punches.push(...page.data);
        if (page.data.length < PAGE || punches.length >= page.count) {
          return punches;
        }
      }
    }
  );
  if (!pending.ok) {
    return pending;
  }
  const punches = pending.value.filter(
    ({ organisation_id }) => organisation_id === organisationId
  );
  return {
    ok: true,
    value: { elsewhere: pending.value.length - punches.length, punches },
  };
}

/** The punch counts as attendance (`attendance.punches.approve`). Safe to repeat. */
export function approvePunch(
  accessToken: string,
  punchId: string
): Promise<WriteOutcome<null>> {
  return sendHr("hr-punch-decision", accessToken, async (client) => {
    hrApproveClockPunchStatus200Schema.parse(
      await hrApproveClockPunch({
        body: {},
        client,
        path: { punch_id: punchId },
      }).unwrap()
    );
    return null;
  });
}

/** The punch never counts (`attendance.punches.reject`); the employee reads the reason. */
export function rejectPunch(
  accessToken: string,
  punchId: string,
  reason: string
): Promise<WriteOutcome<null>> {
  return sendHr("hr-punch-decision", accessToken, async (client) => {
    hrRejectClockPunchStatus200Schema.parse(
      await hrRejectClockPunch({
        body: { reason },
        client,
        path: { punch_id: punchId },
      }).unwrap()
    );
    return null;
  });
}
