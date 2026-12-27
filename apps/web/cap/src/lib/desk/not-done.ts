/**
 * What the desk refused because the page was older than its last update. Such a page
 * may load itself again before anybody has read the answer, so the answer also leaves
 * this short-lived note for the next page (`NotDoneNotice`). One cookie holds the notes
 * of all pages of the desk, one for each warning.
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

/** Between the parts of a note, and between notes. */
const PART = ".";
const NEXT = "~";

/** More pages than this at once are not one person's desk. */
const MOST = 4;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

interface Note {
  /** The warning it is about; null for a call that names none. */
  readonly alertId: string | null;
  readonly kind: Kind;
  readonly time: number;
}

/** The note for a refused call, or null for a call that changes nothing. */
export function notDoneNote(
  template: string,
  now: Date,
  alertId: string | null = null
): string | null {
  // The page runs this check by itself; nobody asked for anything.
  if (template.endsWith("/validate")) return null;
  const step = STEPS.find(([end]) => template.endsWith(end));
  return write({ alertId, kind: step?.[1] ?? "other", time: now.getTime() });
}

function write({ alertId, kind, time }: Note): string {
  return [kind, time, ...(alertId ? [alertId] : [])].join(PART);
}

/** The notes in the cookie that are ours, old ones too. */
function parse(value: string): Note[] {
  return value.split(NEXT).flatMap((text) => {
    const [kind = "", time = "", alertId = null] = text.split(PART);
    if (!(Object.hasOwn(TITLES, kind) && time && Number.isFinite(+time)))
      return [];
    if (alertId !== null && !UUID.test(alertId)) return [];
    return [{ alertId, kind: kind as Kind, time: Number(time) }];
  });
}

function isFresh(note: Note, now: Date): boolean {
  const age = now.getTime() - note.time;
  return age >= -CLOCK_SLACK_MS && age <= NOT_DONE_SECONDS * 1000;
}

const isStep = (note: Note) => note.kind !== "other";

/**
 * The cookie with a new note in it. Each warning has one note, the newest, but a
 * refused save does not take the place of a refused step on the same warning.
 */
export function addNote(kept: string, note: string, now: Date): string {
  const [added] = parse(note);
  const fresh = parse(kept).filter((one) => isFresh(one, now));
  if (!added) return fresh.map(write).join(NEXT);
  const same = fresh.find((one) => one.alertId === added.alertId);
  if (same && isStep(same) && !isStep(added))
    return fresh.map(write).join(NEXT);
  return [...fresh.filter((one) => one !== same), added]
    .slice(-MOST)
    .map(write)
    .join(NEXT);
}

/**
 * The cookie after a call was sent on. A step on a warning answers what is said about
 * that warning only; a save answers a refused save, never a refused step.
 */
export function answerNotes(kept: string, sent: string): string {
  const [call] = parse(sent);
  if (!call) return kept;
  return parse(kept)
    .filter(
      (one) =>
        (isStep(one) && !isStep(call)) ||
        (one.alertId !== null && one.alertId !== call.alertId)
    )
    .map(write)
    .join(NEXT);
}

/** The notes in words, without those that are too old. */
export function readNotDoneNotes(
  value: string,
  now: Date
): { alertId: string | null; at: string; title: string }[] {
  return parse(value)
    .filter((note) => isFresh(note, now))
    .map(({ alertId, kind, time }) => ({
      alertId,
      at: new Date(time).toISOString(),
      title: TITLES[kind],
    }));
}
