import type {
  CapDisseminationCreatePropertiesChannelEnum,
  CapLifecycleState,
} from "@barrelsgd/api-client";
import { localDateTime } from "@barrelsgd/gms/products";

/**
 * Shared by the server and the browser form, so no "server-only" here. The
 * channel names are the only words staff see for each API channel.
 */
export const DISSEMINATION_CHANNEL_LABELS: Record<
  CapDisseminationCreatePropertiesChannelEnum,
  string
> = {
  sms: "Text message (SMS)",
  email: "Email",
  radio: "Radio",
  television: "Television",
  social_media: "Social media",
  phone: "Phone",
  disaster_agency: "Disaster agency",
  airport: "Airport",
  website: "Website",
  other: "Other",
};

/**
 * Mirrors DISSEMINATED_STATES in the API (`src/cap/dissemination.py`), which
 * decides. A warning that was never published has no log to show.
 */
export function hasDisseminationLog(state: CapLifecycleState): boolean {
  return state === "PUBLISHED" || state === "EXPIRED" || state === "CANCELLED";
}

/**
 * Mirrors CLOSED_STATES in the API (`src/cap/dissemination.py`), which decides.
 * Only a closed warning takes a post-event review note.
 */
export function isClosedAlert(state: CapLifecycleState): boolean {
  return state === "EXPIRED" || state === "CANCELLED";
}

/** Grenada is UTC−04:00 all year, with no daylight saving. */
const GRENADA_OFFSET_MS = 4 * 60 * 60 * 1000;

/** A typed Grenada time ("YYYY-MM-DDTHH:mm") as a UTC ISO instant, or null if it is not a real time. */
export function grenadaInputToIso(value: string): string | null {
  const time = localDateTime(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** A UTC instant as the value a datetime-local input shows, in Grenada time. */
export function grenadaInputNow(now: Date): string {
  return new Date(now.getTime() - GRENADA_OFFSET_MS).toISOString().slice(0, 16);
}
