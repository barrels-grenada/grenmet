const LINK =
  "border-pwa-muted flex min-h-14 items-center justify-center rounded-xl border-2 px-5 py-2 text-center text-lg font-semibold";

/**
 * The way on for a person whose account this app refuses: the sign-in site sends them
 * to the account app, where they name their organisation and its administrator decides.
 * Nothing is asked for by opening the link.
 */
export function AskToJoin({
  app,
  authUrl,
  className = LINK,
}: {
  /** The app's key at the sign-in service. */
  readonly app: string;
  readonly authUrl: string;
  readonly className?: string;
}) {
  const url = new URL("/organisations/join", authUrl);
  url.searchParams.set("app", app);
  return (
    <a className={className} href={url.toString()}>
      Ask to join
    </a>
  );
}
