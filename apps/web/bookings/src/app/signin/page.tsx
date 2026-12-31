import "../page-transitions.css";
import { getSafeLocalReturnTo } from "@barrelsgd/auth/server";
import { SignInNotFinished } from "@barrelsgd/ui/components/sign-in-not-finished";
import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to Barrels Bookings with your Barrels account.",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

interface SignInPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function first(value: string | string[] | undefined): string | null {
  const item = Array.isArray(value) ? value[0] : value;
  return item?.trim() || null;
}

/**
 * Single sign-on (ADR-0017): /auth/start hands off to auth.barrels.gd. The
 * person returns to the safe `returnTo` they started on (a public page stays a
 * public page; the studio's own links pass their `/studio` path). A failed
 * hand-off lands back here with `sign_in=expired`; redirecting again would
 * loop, so say what happened and let the person retry.
 */
export default async function SignIn({ searchParams }: SignInPageProps) {
  const params = await searchParams;
  const returnTo = getSafeLocalReturnTo(first(params.returnTo)) ?? "/";
  const start = `/auth/start?${new URLSearchParams({ returnTo })}`;

  if (first(params.sign_in) !== "expired") redirect(start as Route);

  return (
    <main className="px-6 py-16" id="main-content">
      <SignInNotFinished
        app="Bookings"
        help="Contact Barrels Grenada if it keeps happening."
        retryHref={start}
      />
    </main>
  );
}
