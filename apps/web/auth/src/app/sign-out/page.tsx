import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { signOutAction } from "@/app/actions";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import {
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { getSafeReturnTo, readQueryParam } from "@/lib/return-to";
import { signedInPerson } from "@/lib/signed-in-person";

export const metadata: Metadata = { title: "Sign out — Barrels account" };
export const dynamic = "force-dynamic";

/**
 * "Sign out" in the top bar of a static site (the homepage, Games, Learn). Such a
 * site has no session to end, and a link must never sign anybody out by itself, so
 * this page asks once and then ends the sessions, as the account app does.
 */
export default async function SignOutPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const back = getSafeReturnTo(readQueryParam((await searchParams).returnTo));
  const person = await signedInPerson();
  if (!person) redirect("/signed-out");
  return (
    <AuthShell>
      <AuthHeading title="Sign out of Barrels?">
        <span className="wrap-anywhere">
          You are signed in as {person.name}. This signs you out of every
          Barrels app, on all your devices.
        </span>
      </AuthHeading>
      <div className="grid gap-3">
        <form action={signOutAction}>
          <input name="account" type="hidden" value={person.id} />
          <input name="returnTo" type="hidden" value="/signed-out?all=1" />
          <button className={primaryButtonClass} type="submit">
            Sign out
          </button>
        </form>
        <a className={secondaryButtonClass} href={back ?? "/"}>
          Stay signed in
        </a>
      </div>
    </AuthShell>
  );
}
