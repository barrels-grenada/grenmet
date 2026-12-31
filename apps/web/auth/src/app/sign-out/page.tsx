import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { signOutAction, signOutThisDeviceAction } from "@/app/actions";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import {
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { reportError } from "@/lib/report-error";
import { getSafeReturnTo, readQueryParam } from "@/lib/return-to";
import { SESSION_MARK_FIELD, sessionMark } from "@/lib/session-mark";
import type { SignedInPerson } from "@/lib/signed-in-person";
import { signedInPerson } from "@/lib/signed-in-person";

export const metadata: Metadata = { title: "Sign out — Barrels account" };
export const dynamic = "force-dynamic";

function MayBeLocked({ back, mark }: { back: string | null; mark: string }) {
  return (
    <AuthShell>
      <AuthHeading title="Sign out on this browser?">
        We could not see who is signed in here. A sign-in on this browser may be
        locked, not ended. Sign out, so that nobody can use it here. Your other
        devices stay signed in.
      </AuthHeading>
      <div className="grid gap-3">
        <form action={signOutThisDeviceAction}>
          <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
          <button className={primaryButtonClass} type="submit">
            Sign out on this browser
          </button>
        </form>
        <a className={secondaryButtonClass} href={back ?? "/"}>
          Go back
        </a>
      </div>
    </AuthShell>
  );
}

/**
 * "Sign out" in the top bar of a static site (the homepage, Games, Learn). Such a
 * site has no session to end, and a link must never sign anybody out by itself, so
 * this page asks whether to sign out in this browser or on every device.
 */
export default async function SignOutPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const back = getSafeReturnTo(readQueryParam((await searchParams).returnTo));
  let person: SignedInPerson | null = null;
  try {
    person = await signedInPerson();
  } catch (error) {
    // Nobody can say who is signed in, and a sign-out is never refused for that.
    reportError(error, "auth-session");
  }
  const mark = await sessionMark();
  if (!person) {
    // A work session past its hour is locked, not ended: it answers like nobody,
    // and an unlock brings it back. Whose it is cannot be read, so the form names
    // nobody, and that ends this session in this browser only.
    if (mark) return <MayBeLocked back={back} mark={mark} />;
    redirect("/signed-out");
  }
  return (
    <AuthShell>
      <AuthHeading title="Sign out of Barrels?">
        <span className="wrap-anywhere">
          You are signed in as {person.name}. “Sign out” ends every Barrels app
          in this browser. “Sign out everywhere” also ends them on your other
          devices.
        </span>
      </AuthHeading>
      <div className="grid gap-3">
        <form action={signOutThisDeviceAction}>
          <input name="account" type="hidden" value={person.id} />
          <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
          <button className={primaryButtonClass} type="submit">
            Sign out
          </button>
        </form>
        <form action={signOutAction}>
          <input name="account" type="hidden" value={person.id} />
          <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
          <input name="returnTo" type="hidden" value="/signed-out?all=1" />
          <button className={secondaryButtonClass} type="submit">
            Sign out everywhere
          </button>
        </form>
        <a className={secondaryButtonClass} href={back ?? "/"}>
          Stay signed in
        </a>
      </div>
    </AuthShell>
  );
}
