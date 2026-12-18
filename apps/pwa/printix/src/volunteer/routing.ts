/** A volunteer invite opens here: `<origin>/volunteer#invite=<secret>` (the API builds it). */
export const VOLUNTEER_PATH = "/volunteer";

/** Whether an address is the volunteer screen (exactly `/volunteer`, or `/volunteer/`). */
export function isVolunteerPath(pathname: string): boolean {
  return pathname === VOLUNTEER_PATH || pathname === `${VOLUNTEER_PATH}/`;
}
