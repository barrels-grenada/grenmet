import { AIRPORT_CODES } from "@/lib/report-format";

/** Only a known code can travel in a report address. */
export function airportQuery(code: unknown): string {
  return typeof code === "string" && AIRPORT_CODES.includes(code)
    ? `?airport=${code}`
    : "";
}

/** What the shared guards need to know about the Security shift pages. */

const SLUG = "[A-Za-z0-9-]{1,100}";
const ID = "[A-Za-z0-9_-]{1,100}";

/** The pages that show a form's outcome once. */
export const SECURITY_PAGE = new RegExp(
  `^/${SLUG}/security(?:/(?:setup|(?:reports|rounds|shifts)/${ID}))?$`,
  "u"
);

/** A form that makes a record -> the page it is on. */
const NEW: Record<string, string> = {
  patrol: "/setup",
  post: "/setup",
  report: "/reports/new",
  shift: "",
};
const NEW_ROUTE = /^security\/register\/([a-z]{1,20})$/u;
/** A step on a record -> the page it is on; `true` is the record's own page. */
const STEPS: Record<string, string | true> = {
  "duties/leave": "",
  "patrols/edit": "/setup",
  "patrols/start": "",
  "posts/edit": "/setup",
  "posts/place": "",
  "posts/take": "",
  "reports/close": true,
  "reports/incident": true,
  "reports/note": true,
  "rounds/finish": true,
  "rounds/point": true,
  "shifts/accept": true,
  "shifts/handover": true,
  "staff/airports": "/setup",
};
const STEP_ROUTE = new RegExp(
  `^security/([a-z]{1,20})/(${ID})/([a-z]{1,20})$`,
  "u"
);

/** The page a write route's form is on, or null for another part of the app. */
export function securityFormPage(org: string, route: string): string | null {
  const base = `/${org}/security`;
  const [, made] = NEW_ROUTE.exec(route) ?? [];
  if (made) return Object.hasOwn(NEW, made) ? `${base}${NEW[made]}` : null;
  const [, part, id, step] = STEP_ROUTE.exec(route) ?? [];
  const name = `${part}/${step}`;
  if (!Object.hasOwn(STEPS, name)) return null;
  const page = STEPS[name];
  return page === true ? `${base}/${part}/${id}` : `${base}${page}`;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const SECURITY_SUBJECT = {
  "guard-accept": "The handover is accepted.",
  "guard-airports": "Where this person works is saved.",
  "guard-close": "The report is closed.",
  "guard-finish": "The round has ended.",
  "guard-handover":
    "The shift is handed over. Somebody else accepts it on this page.",
  "guard-incident": "The report is linked to the incident.",
  "guard-leave": "The post is left.",
  "guard-note": "The note is added.",
  "guard-patrol": "The patrol is saved.",
  "guard-place": "The person is placed at the post.",
  "guard-point": "The point is saved.",
  "guard-post": "The post is saved.",
  "guard-report": "The report is sent.",
  "guard-round": "The round is started.",
  "guard-shift": "The shift is started.",
  "guard-take": "You are at the post now.",
} as const;
