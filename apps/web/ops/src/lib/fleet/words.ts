import type {
  Answer,
  Drive,
  DriveReason,
  KeyEventPublic,
  KeyStatus,
  Kind,
  ReleaseStop,
  Result,
  VehicleEventPublic,
} from "@barrelsgd/api-client";

export const DRIVE_WORDS: Record<Drive, string> = {
  check_first: "Check first",
  no: "Do not drive",
  yes: "May drive",
};

export const REASON_WORDS: Record<DriveReason, string> = {
  blocked: "Blocked",
  failed_today: "Failed the check of today",
  insurance_ended: "The insurance ended",
  licence_ended: "The licence ended",
  not_checked_today: "Not checked today",
  retired: "Retired",
};

export const KIND_WORDS: Record<Kind, string> = {
  bus: "Bus",
  car: "Car",
  fire_vehicle: "Fire vehicle",
  motorcycle: "Motorcycle",
  other: "Other vehicle",
  tractor: "Tractor",
  trailer: "Trailer",
  truck: "Truck",
  van: "Van",
};

export const RESULT_WORDS: Record<Result, string> = {
  failed: "Failed",
  faults: "Small faults",
  passed: "In order",
};

export const ANSWER_WORDS: Record<Answer["answer"], string> = {
  fault: "Fault",
  not_applicable: "Does not apply",
  ok: "OK",
};

export const DATE_WORDS = {
  insurance_until: "Insurance until",
  licence_until: "Licence until",
  service_due_on: "Service due",
} as const;

/** The details of a vehicle as its form names them. */
export const TEXT_WORDS = {
  asset_code: "Asset code",
  home_place: "Where it belongs",
  name: "Name",
  registration: "Registration",
} as const;

/** Why the vehicle on the page cannot be released by the person who reads it. */
export const STOP_WORDS: Record<ReleaseStop, string> = {
  open_fault:
    "It can be released once the repair of every safety fault is recorded.",
  own_repair:
    "You repaired this vehicle, or have the work order of its repair, so somebody else has to release it.",
  unfinished_order:
    "It can be released once the work order of its repair is finished, closed or cancelled. That news can take a minute to arrive here.",
};

export const EVENT_WORDS: Record<VehicleEventPublic["action"], string> = {
  blocked: "Blocked",
  changed: "Details changed",
  dates_changed: "Date changed",
  released: "Released",
  retired: "Retired",
};

/** The states of the work order of a fault, as the fault knows them. */
export const ORDER_WORDS: Record<string, string> = {
  assigned: "given to somebody",
  cancelled: "cancelled",
  closed: "closed",
  done: "done",
  in_progress: "under way",
  not_asked: "not asked for",
  open: "open",
  refused: "refused",
  requested: "asked for, no answer yet",
  waiting: "waiting",
};

export const KEY_WORDS: Record<KeyStatus, string> = {
  in: "In storage",
  lost: "Lost",
  out: "Signed out",
  retired: "Retired",
};

export const KEY_EVENT_WORDS: Record<KeyEventPublic["action"], string> = {
  changed: "Details changed",
  declined: "Offer declined",
  found: "Found",
  handed_over: "Handed over",
  offered: "Offered",
  reported_lost: "Reported lost",
  retired: "Retired",
  signed_out: "Signed out",
  taken_back: "Taken back",
  withdrawn: "Offer taken back",
};
