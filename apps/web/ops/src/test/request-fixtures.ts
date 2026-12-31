import type {
  FoundItemPublic,
  RequestHistoryEntry,
  SenderRequestDetail,
  SenderRequestSummary,
} from "@barrelsgd/api-client";

export const OFFICER = "11111111-1111-4111-8111-111111111111";

export function summary(
  overrides: Partial<SenderRequestSummary> = {}
): SenderRequestSummary {
  return {
    id: "req_00000000000000a1",
    reference: "REQ-7K4Q-X9MD-3HTP",
    kind: "lost_property",
    state: "new",
    needs_approval: false,
    airport: null,
    sender_name: "Jane Reader",
    assignee_user_id: null,
    assignee_name: null,
    team: null,
    created_at: "2026-12-24T02:30:00Z",
    state_changed_at: "2026-12-24T02:30:00Z",
    ...overrides,
  };
}

export function line(
  overrides: Partial<RequestHistoryEntry> = {}
): RequestHistoryEntry {
  return {
    action: "received",
    actor_user_id: null,
    actor_name: null,
    text: null,
    sent_to_sender: false,
    mail: "sent",
    created_at: "2026-12-24T02:30:00Z",
    ...overrides,
  };
}

export function detail(
  overrides: Partial<SenderRequestDetail> = {}
): SenderRequestDetail {
  return {
    ...summary(),
    sender_email: "jane@example.com",
    sender_phone: null,
    details: {
      kind: "lost_property",
      category: "bag",
      description: "Blue backpack",
      lost_on: "2026-12-22",
      lost_where: "Check-in hall",
      flight_number: null,
    },
    closed_at: null,
    contact_removed_at: null,
    history: [line()],
    steps: [],
    found_item_ids: [],
    collected_item_ids: [],
    can_open_found_items: true,
    ...overrides,
  };
}

export function foundItem(
  overrides: Partial<FoundItemPublic> = {}
): FoundItemPublic {
  return {
    id: "fnd_00000000000000b2",
    reference: "FND-7K4Q-X9MD-3HTP",
    category: "bag",
    description: "Blue backpack",
    found_on: "2026-12-22",
    place_found: "Gate 2",
    airport: null,
    storage_place: "Shelf 4",
    state: "stored",
    request_id: null,
    handed_over_to: null,
    identity_checked: false,
    disposal_note: null,
    released_at: null,
    created_at: "2026-12-22T12:00:00Z",
    steps: [],
    ...overrides,
  };
}
