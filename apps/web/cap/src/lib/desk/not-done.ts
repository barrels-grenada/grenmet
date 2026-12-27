/**
 * What the desk refused because the page was older than its last update. Such a page
 * may load itself again before anybody has read the answer, so the answer also leaves
 * this short-lived note for the next page (`NotDoneNotice`).
 */
export const NOT_DONE_COOKIE = "__Host-cap_desk_not_done";

/** Long enough for a page to load again on a slow line. */
export const NOT_DONE_SECONDS = 120;

/** Two servers of the desk may differ by this much. */
const CLOCK_SLACK_MS = 5000;

/** What the `__Host-` prefix asks for: Secure, path / and no Domain. */
export const NOT_DONE_OPTIONS = {
  httpOnly: true,
  path: "/",
  sameSite: "lax",
  secure: true,
} as const;

const TITLES = {
  approve: "The approval was not done",
  cancel: "The cancellation was not done",
  emergency: "The emergency publish was not done",
  expire: "The expiry was not done",
  other: "Your last action was not done",
  publish: "The publish was not done",
  submit: "The submission was not done",
} as const;

type Kind = keyof typeof TITLES;

/** The steps on a warning, by the end of their address; anything else is "other". */
const STEPS: readonly (readonly [string, Kind])[] = [
  ["/approve", "approve"],
  ["/cancel", "cancel"],
  ["/emergency-publish", "emergency"],
  ["/expire", "expire"],
  ["/publish", "publish"],
  ["/submit", "submit"],
];

const SEPARATOR = ".";

/** The note for a refused call, or null for a call that changes nothing. */
export function notDoneNote(template: string, now: Date): string | null {
  // The page runs this check by itself; nobody asked for anything.
  if (template.endsWith("/validate")) return null;
  const step = STEPS.find(([end]) => template.endsWith(end));
  const kind = step?.[1] ?? "other";
  return `${kind}${SEPARATOR}${now.getTime()}`;
}

/** Whether the note is about a step on a warning, so that it may not stand where it should. */
export const isWarningNote = (note: string) =>
  !note.startsWith(`other${SEPARATOR}`);

/** The note in words, or null when it is none of ours or too old. */
export function readNotDoneNote(
  note: string,
  now: Date
): { at: string; title: string } | null {
  const [kind = "", time = ""] = note.split(SEPARATOR);
  const at = new Date(Number(time));
  const age = now.getTime() - at.getTime();
  if (!(Object.hasOwn(TITLES, kind) && time)) return null;
  if (!(age >= -CLOCK_SLACK_MS && age <= NOT_DONE_SECONDS * 1000)) return null;
  return { at: at.toISOString(), title: TITLES[kind as Kind] };
}
