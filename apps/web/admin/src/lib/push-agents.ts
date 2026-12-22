// On-site devices (push agents, #1314): state wording and form parsing. Client-safe
// and pure; the server-only calls are in `push-agents-api.ts`.

/** The console keys (`apps/api/fastapi/src/auth/register.py`); FastAPI re-checks each. */
export const DEVICES_READ_KEY = "organisations.push_agents.read";
export const DEVICES_PAIR_KEY = "organisations.push_agents.pair";
export const DEVICES_REVOKE_KEY = "organisations.push_agents.revoke";

export const DEVICES_PAGE_SIZE = 100;

export const LABEL_MAX = 120;

/**
 * How long a code may work, in minutes. The API allows up to 48 hours; the screen
 * offers 24 at most, also now that an unused code can be cancelled (#4652).
 */
export const EXPIRY_CHOICES = [
  { minutes: 60, label: "1 hour" },
  { minutes: 480, label: "8 hours" },
  { minutes: 1440, label: "24 hours" },
] as const;

const MINUTE_MS = 60_000;
/** A device reports every five minutes; three missed reports is lost contact. */
export const LOST_CONTACT_MS = 15 * MINUTE_MS;

export type DeviceState = "online" | "lost" | "waiting" | "expired" | "revoked";

export interface DeviceTimes {
  created_at: string;
  expires_at: string;
  last_heartbeat_at?: string | null;
  revoked_at?: string | null;
}

export function deviceState(device: DeviceTimes, now: Date): DeviceState {
  if (device.revoked_at) return "revoked";
  if (Date.parse(device.expires_at) <= now.getTime()) return "expired";
  if (!device.last_heartbeat_at) return "waiting";
  const silent = now.getTime() - Date.parse(device.last_heartbeat_at);
  return silent <= LOST_CONTACT_MS ? "online" : "lost";
}

const TIME_ZONE = "America/Grenada";
const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  timeZone: TIME_ZONE,
});
const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: TIME_ZONE,
  year: "numeric",
});

/** `14:20` for today in Grenada, `19 December 2026, 14:20` for any other day. */
export function grenadaTime(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = clock.format(at);
  return day.format(at) === day.format(now)
    ? time
    : `${day.format(at)}, ${time}`;
}

/** The last contact in plain words. */
export function contactText(device: DeviceTimes, now: Date): string {
  const state = deviceState(device, now);
  const last = device.last_heartbeat_at;
  if (!last) {
    return `No contact yet. Paired ${grenadaTime(device.created_at, now)}.`;
  }
  if (state === "lost") return `No contact since ${grenadaTime(last, now)}`;
  if (state === "online") {
    const minutes = Math.floor(
      Math.max(0, now.getTime() - Date.parse(last)) / MINUTE_MS
    );
    if (minutes < 1) return "Last contact less than a minute ago";
    return `Last contact ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  }
  return `Last contact ${grenadaTime(last, now)}`;
}

/** Where the focus goes after a revoke or a cancel: the row it was about. */
export const LIST_HEADING_ID = "list-heading";
export const deviceRowId = (deviceId: string) => `device-${deviceId}`;
export const codeRowId = (codeId: string) => `code-${codeId}`;

/** Tells an open code panel that its code no longer works. Carries the id only. */
const CODE_CANCELLED = "barrels-admin:pairing-code-cancelled";

export function announceCancelledCode(codeId: string): void {
  window.dispatchEvent(new CustomEvent(CODE_CANCELLED, { detail: codeId }));
}

export function onCancelledCode(listener: (codeId: string) => void) {
  const handle = (event: Event) =>
    listener(String((event as CustomEvent<unknown>).detail));
  window.addEventListener(CODE_CANCELLED, handle);
  return () => window.removeEventListener(CODE_CANCELLED, handle);
}

export function pageNumber(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "1", 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 10_000
    ? parsed
    : 1;
}

const ROW_ID = /^[\w-]{1,100}$/u;

/** A device's or a pairing code's id, as it may stand in an API path. */
export function parseRowId(value: string): string | undefined {
  return ROW_ID.test(value) ? value : undefined;
}

export type PairingFields =
  | { ok: true; label: string; minutes: number }
  | { ok: false; message: string };

export function parsePairingFields(data: FormData): PairingFields {
  const label = String(data.get("label") ?? "").trim();
  if (!label || label.length > LABEL_MAX) {
    return {
      ok: false,
      message: `Say what the device is, in 1 to ${LABEL_MAX} characters.`,
    };
  }
  const minutes = Number(data.get("minutes"));
  if (!EXPIRY_CHOICES.some((choice) => choice.minutes === minutes)) {
    return { ok: false, message: "Choose how long the code should work." };
  }
  return { ok: true, label, minutes };
}

/**
 * What making a code ended with. It is the action's answer, held in the form's
 * memory only: never a cookie, a URL or a notice code.
 */
export type PairingResult =
  | {
      status: "created";
      id: string;
      code: string;
      /** The API's `expires_at` less its `created_at`, so no clock is compared. */
      lifetimeMs: number;
      expiresText: string;
      label: string;
    }
  | { status: "refused"; message: string }
  | { status: "step-up" };

/** What to tell someone the API refuses for want of two-step sign-in. */
export const TWO_STEP_TEXT =
  "This needs two-step sign-in. Set up two-step verification in your account security, or sign in again with your authenticator or a recovery code, then retry.";

/** The API's words for that refusal (as `moderation-form.ts` reads them). */
export const TWO_STEP_DETAIL =
  /superuser_mfa_required|two-step|authenticator/iu;

export const DEVICE_NOTICES = {
  "device-revoked": "The device is revoked. Its next call is refused.",
  "device-missing": "Problem: that device no longer exists. Refresh the list.",
  "device-forbidden":
    "Problem: you are not allowed to revoke devices. Nothing was changed.",
  "device-failed":
    "Problem: the device was not revoked. Nothing was changed. Try again.",
  "code-cancelled": "The code is cancelled. It can no longer pair a device.",
  "code-used":
    "Problem: this code has already paired a device. Refresh the list, then revoke that device.",
  "code-ended":
    "This code no longer works: it has expired or was already cancelled. Refresh the list.",
  "code-missing": "Problem: that code no longer exists. Refresh the list.",
  "code-forbidden":
    "Problem: you are not allowed to cancel codes. Nothing was changed.",
  "code-failed":
    "Problem: the code was not cancelled. Nothing was changed. Try again.",
  "two-step": `Problem: nothing was changed. ${TWO_STEP_TEXT}`,
  "too-many":
    "Problem: too many requests in a short time. Nothing was changed. Wait a minute, then try again.",
  // A 5xx, a timeout or a lost connection: it may have been saved.
  unconfirmed:
    "Problem: we couldn't confirm it. Refresh the list, then try again if nothing has changed.",
} as const;

export type DeviceNoticeCode = keyof typeof DEVICE_NOTICES;

/** What a revoke or a cancel ended with, shown at its own row. */
export interface RowResult {
  notice: DeviceNoticeCode | "step-up-required";
}
