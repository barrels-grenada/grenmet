import "server-only";
import type {
  ParkingPermitCreate,
  ParkingPermitIssue,
  ParkingPermitListPublic,
  ParkingPermitPublic,
  ParkingPermitSubmit,
} from "@barrelsgd/api-client";
import {
  hrCreateParkingPermit,
  hrCreateParkingPermitStatus201Schema,
  hrGetHrProfileMe,
  hrGetHrProfileMeStatus200Schema,
  hrGetParkingPermits,
  hrGetParkingPermitsStatus200Schema,
  hrIssueParkingDecal,
  hrIssueParkingDecalStatus200Schema,
  hrSubmitParkingPermit,
  hrSubmitParkingPermitStatus200Schema,
  hrUpdateParkingPermit,
  hrUpdateParkingPermitStatus200Schema,
} from "@barrelsgd/api-client";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";

export const PARKING_PAGE_SIZE = 20;

/** The most the API gives in one answer; it has no read for one application. */
const EVERY = 1000;

function loadPermits(
  accessToken: string,
  query: { department_id?: string; page: number; size: number }
): Promise<HrLoad<ParkingPermitListPublic>> {
  return loadHr("hr-parking", accessToken, async (client) =>
    hrGetParkingPermitsStatus200Schema.parse(
      await hrGetParkingPermits({ client, query }).unwrap()
    )
  );
}

/**
 * One page of the person's own applications, newest first: those they hold or sent, in
 * every organisation.
 */
export function loadMyParking(
  accessToken: string,
  page: number
): Promise<HrLoad<ParkingPermitListPublic>> {
  return loadPermits(accessToken, { page, size: PARKING_PAGE_SIZE });
}

/** One page of a department's applications, newest first. The API decides who may see them. */
export function loadDepartmentParking(
  accessToken: string,
  departmentId: string,
  page: number
): Promise<HrLoad<ParkingPermitListPublic>> {
  return loadPermits(accessToken, {
    department_id: departmentId,
    page,
    size: PARKING_PAGE_SIZE,
  });
}

/** One application from the person's own list, or from a department's; null when it is not there. */
export async function findParking(
  accessToken: string,
  permitId: string,
  departmentId?: string
): Promise<HrLoad<ParkingPermitPublic | null>> {
  const load = await loadPermits(accessToken, {
    department_id: departmentId,
    page: 1,
    size: EVERY,
  });
  return load.ok
    ? {
        ok: true,
        value: load.value.data.find((item) => item.id === permitId) ?? null,
      }
    : load;
}

/** The phone number on the person's own profile, to fill in; empty when it could not be read. */
export async function loadMyPhone(accessToken: string): Promise<string> {
  const load = await loadHr("hr-parking-phone", accessToken, async (client) =>
    hrGetHrProfileMeStatus200Schema.parse(
      await hrGetHrProfileMe({ client }).unwrap()
    )
  );
  return load.ok ? (load.value.identity.phone ?? "") : "";
}

/** A draft, or with `as_draft` false a signed application that goes to the approvers. */
export function createParking(
  accessToken: string,
  body: ParkingPermitCreate
): Promise<WriteOutcome<ParkingPermitPublic>> {
  return sendHr("hr-parking-create", accessToken, async (client) =>
    hrCreateParkingPermitStatus201Schema.parse(
      await hrCreateParkingPermit({ body, client }).unwrap()
    )
  );
}

/** Writes the whole application, so `body` must hold everything. */
export function updateParking(
  accessToken: string,
  permitId: string,
  body: ParkingPermitCreate
): Promise<WriteOutcome<ParkingPermitPublic>> {
  return sendHr("hr-parking-update", accessToken, async (client) =>
    hrUpdateParkingPermitStatus200Schema.parse(
      await hrUpdateParkingPermit({
        body,
        client,
        path: { permit_id: permitId },
      }).unwrap()
    )
  );
}

export function submitParking(
  accessToken: string,
  permitId: string,
  body: ParkingPermitSubmit
): Promise<WriteOutcome<ParkingPermitPublic>> {
  return sendHr("hr-parking-submit", accessToken, async (client) =>
    hrSubmitParkingPermitStatus200Schema.parse(
      await hrSubmitParkingPermit({
        body,
        client,
        path: { permit_id: permitId },
      }).unwrap()
    )
  );
}

/** Records who got which decal. The same values twice change nothing. */
export function issueDecal(
  accessToken: string,
  permitId: string,
  body: ParkingPermitIssue
): Promise<WriteOutcome<ParkingPermitPublic>> {
  return sendHr("hr-parking-issue", accessToken, async (client) =>
    hrIssueParkingDecalStatus200Schema.parse(
      await hrIssueParkingDecal({
        body,
        client,
        path: { permit_id: permitId },
      }).unwrap()
    )
  );
}
