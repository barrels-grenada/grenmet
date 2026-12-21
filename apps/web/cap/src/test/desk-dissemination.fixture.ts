import type {
  CapDisseminationEntryPublic,
  CapDisseminationLogPublic,
} from "@barrelsgd/api-client";

export const DISSEMINATION_ALERT_ID = "11111111-2222-4333-8444-555555555555";
export const DISSEMINATION_RECORDER_ID = "33333333-3333-4333-8333-333333333333";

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
    recorded_by_user_id: DISSEMINATION_RECORDER_ID,
    ...overrides,
  };
}

export function disseminationLog(
  entries: CapDisseminationEntryPublic[] = []
): CapDisseminationLogPublic {
  return { alert_id: DISSEMINATION_ALERT_ID, entries, reviews: [] };
}
