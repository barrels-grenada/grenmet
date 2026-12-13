import { getSafeLocalReturnTo } from "@barrelsgd/auth/server";
import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { env } from "@/env";

// The layout template adds " | Barrels Events".
export const metadata = { title: "Sign in" };

export default async function SignInPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<{ returnTo?: string; sign_in?: string }>;
}>) {
  const { returnTo, sign_in: signIn } = await searchParams;
  const destination = getSafeLocalReturnTo(returnTo) ?? "/me";
  const start = `/auth/start?${new URLSearchParams({ returnTo: destination })}`;
  // The one front door (ADR-0017, ADR-0086): sign in with the Barrels account on
  // auth.barrels.gd (passkey, email code, Google or password). Events has no
  // sign-in form of its own. A failed attempt lands back here with
  // sign_in=expired rather than looping.
  if (env.EVENTS_SSO_CLIENT_SECRET && signIn !== "expired") {
    redirect(start as Route);
  }
  return (
    <section className="mx-auto max-w-sm space-y-6 py-10">
      <div className="space-y-2">
        <h1 className="font-display text-heading-2 font-bold">
          Sign in to Barrels Events
        </h1>
        <p className="text-body text-muted-foreground">
          {env.EVENTS_SSO_CLIENT_SECRET
            ? "That sign-in link expired."
            : "Sign-in is not switched on here yet."}
        </p>
      </div>
      {env.EVENTS_SSO_CLIENT_SECRET ? (
        <a className={cn(buttonVariants(), "w-full")} href={start}>
          Try again
        </a>
      ) : null}
    </section>
  );
}
