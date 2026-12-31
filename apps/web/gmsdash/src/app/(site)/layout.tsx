import { Logo } from "@barrelsgd/gms/components/logo";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import Link from "next/link";
import { AppShell, DISCLAIMER } from "@/components/shell/app-shell";
import { listMyOrganisations } from "@/lib/api";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function SiteLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const session = await getSession();

  // Signed in: the shared dashboard shell. Signed out: only the public
  // explainer at "/" reaches here (src/proxy.ts), so the plain header stays.
  if (session) {
    const organisations = await listMyOrganisations(session.accessToken);
    return (
      <AppShell
        accountId={session.userId}
        email={session.email}
        entitled={organisations.some((org) => org.entitled)}
        name={session.name}
      >
        {children}
      </AppShell>
    );
  }

  return (
    <div className="flex min-h-screen flex-col">
      <SkipLink />
      <header className="bg-card border-b">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Link className="flex items-center gap-3 leading-tight" href="/">
            <Logo
              alt="Grenada Meteorological Service"
              className="h-8 w-auto"
              variant="monogram"
            />
            <span>
              <span className="block font-semibold">GMS Pro</span>
              <span className="text-muted-foreground block text-xs">
                Grenada Meteorological Service
              </span>
            </span>
          </Link>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <a
              className="hover:bg-muted rounded-md border px-2.5 py-1"
              href="/auth/start"
            >
              Sign in
            </a>
          </div>
        </div>
      </header>
      <main
        className="mx-auto w-full max-w-5xl flex-1 space-y-6 px-4 py-6 outline-none"
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
      >
        {children}
      </main>
      <footer className="text-muted-foreground border-t px-4 py-4 text-center text-xs">
        {DISCLAIMER}
      </footer>
    </div>
  );
}
