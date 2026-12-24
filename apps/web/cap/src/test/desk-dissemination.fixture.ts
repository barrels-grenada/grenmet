import type {
  CapDisseminationEntryPublic,
  CapDisseminationLogPublic,
  CapOfficeToTell,
  CapPostEventReviewPublic,
} from "@barrelsgd/api-client";

export const DISSEMINATION_ALERT_ID = "11111111-2222-4333-8444-555555555555";
export const DISSEMINATION_RECORDER_ID = "33333333-3333-4333-8333-333333333333";
/** A made-up person. */
export const DISSEMINATION_RECORDER_NAME = "Asha Example";

/** One made-up entry: a phone call to the airport tower, recorded by staff. */
export function disseminationEntry(
  overrides: Partial<CapDisseminationEntryPublic> = {}
): CapDisseminationEntryPublic {
  return {
    channel: "phone",
    created_at: "2026-12-21T18:35:00Z",
    disseminated_at: "2026-12-21T18:30:00Z",
    id: "66666666-6666-4666-8666-666666666666",
    note: "Airport duty desk confirmed receipt",
    recipient: "Duty officer, airport tower",
    recorded_by_name: DISSEMINATION_RECORDER_NAME,
    recorded_by_user_id: DISSEMINATION_RECORDER_ID,
    ...overrides,
  };
}

/** One made-up post-event review note, written by staff after the warning ended. */
export function postEventReview(
  overrides: Partial<CapPostEventReviewPublic> = {}
): CapPostEventReviewPublic {
  return {
    body: "Rain gauges passed the warning level twice. Parish office to send the flood log.",
    created_at: "2026-12-21T18:35:00Z",
    id: "77777777-7777-4777-8777-777777777777",
    recorded_by_name: DISSEMINATION_RECORDER_NAME,
    recorded_by_user_id: DISSEMINATION_RECORDER_ID,
    ...overrides,
  };
}

export function disseminationLog(
  entries: CapDisseminationEntryPublic[] = [],
  reviews: CapPostEventReviewPublic[] = [],
  offices: CapOfficeToTell[] = []
): CapDisseminationLogPublic {
  return {
    alert_id: DISSEMINATION_ALERT_ID,
    entries,
    offices_to_tell: offices,
    reviews,
  };
}
