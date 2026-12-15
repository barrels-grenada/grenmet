/** A Scan grant link opens here: `<origin>/open#grant=<token>` (the API builds it). */
export const OPEN_PATH = "/open";

/** Whether an address is the grant-link screen (exactly `/open`, or `/open/`). */
export function isOpenPath(pathname: string): boolean {
  return pathname === OPEN_PATH || pathname === `${OPEN_PATH}/`;
}
