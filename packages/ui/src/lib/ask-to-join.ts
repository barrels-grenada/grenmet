/**
 * Where a person who is refused can ask for access: the sign-in site sends them on
 * to the account app's "Ask to join" page, which names the app. Apps know the sign-in
 * site's address, so no app needs another setting.
 */
export function askToJoinUrl(authAppUrl: string, app: string): string {
  const url = new URL("/organisations/join", authAppUrl);
  url.searchParams.set("app", app);
  return url.toString();
}
