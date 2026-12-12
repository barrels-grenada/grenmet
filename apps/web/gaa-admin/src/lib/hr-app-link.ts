/**
 * Where the portal's HR dashboard sends people to the Barrels HR app
 * (hr.barrels.gd, #2273). Returns undefined when `HR_APP_URL` is unset, so the
 * portal looks as before until the owner turns the host on.
 */
export function hrAppHref(hrAppUrl: string | undefined): string | undefined {
  if (!hrAppUrl) {
    return undefined;
  }
  try {
    const url = new URL(hrAppUrl);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
