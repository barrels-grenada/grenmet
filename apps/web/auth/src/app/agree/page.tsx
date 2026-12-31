import type { Metadata } from "next";
import { unstable_noStore as noStore } from "next/cache";
import { redirect } from "next/navigation";
import { signOutThisDeviceAction } from "@/app/actions";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import {
  errorBoxClass,
  primaryButtonClass,
  textLinkClass,
} from "@/components/form-styles";
import { accountPageUrlFor } from "@/lib/account-links";
import { accountOfReturn } from "@/lib/return-for-account";
import { getSafeReturnTo, readQueryParam } from "@/lib/return-to";
import { readSessionCookie } from "@/lib/session";
import { SESSION_MARK_FIELD, sessionMark } from "@/lib/session-mark";
import { signInPath } from "@/lib/sign-in-links";
import { signedInPerson, whoIsSigningInPath } from "@/lib/signed-in-person";
import { PRIVACY_URL, TERMS_URL } from "@/lib/terms";
import { AGREE_PATH, agreeDestinationForSession } from "@/lib/terms-api";
import { agreeAction } from "./actions";

export const metadata: Metadata = {
  title: "Agree to the updated Terms — Barrels",
};
export const dynamic = "force-dynamic";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * The one "Agree" screen after the Terms or Privacy Notice change (#3419). Shown at
 * the next sign-in, then recorded and never shown again for those versions. It is a
 * plain form post, so it works before hydration and with scripts off.
 */
export default async function AgreePage({ searchParams }: PageProps) {
  noStore();
  const params = await searchParams;
  const returnTo = getSafeReturnTo(readQueryParam(params.returnTo));
  const sessionToken = await readSessionCookie();
  if (!sessionToken)
    redirect(
      signInPath("/", { returnTo: signInPath(AGREE_PATH, { returnTo }) })
    );

  // Already agreed (a second tab, or the back button): carry on.
  if ((await agreeDestinationForSession(sessionToken, returnTo)) === null) {
    redirect(returnTo ?? "/");
  }

  const mark = await sessionMark();
  // Unknown leaves the field empty, which the action answers with the question.
  const person = await signedInPerson().catch(() => null);
  const account = accountOfReturn(returnTo);
  if (person && account && account !== person.id) {
    redirect(whoIsSigningInPath(returnTo));
  }

  // With no account host configured the link would fall back to auth's own home,
  // which sends the person straight back here: show no link instead. Nor when it is
  // not known who this is: the link must never open another account's deletion page.
  const deleteHref = person
    ? accountPageUrlFor(person.id, "/delete-account")
    : null;

  return (
    <AuthShell>
      <AuthHeading title="Our Terms and Privacy Notice have changed">
        Read what changed, then agree to keep using your Barrels account.
      </AuthHeading>
      {readQueryParam(params.failed) === "1" ? (
        <div className={errorBoxClass} role="alert">
          We couldn’t save that. Try again in a moment.
        </div>
      ) : null}
      {person ? (
        <p className="text-body-sm text-muted-foreground wrap-anywhere">
          You are signed in as {person.email}.
        </p>
      ) : null}
      <ul className="text-body-base space-y-2">
        <li>
          <a
            className={`${textLinkClass} underline`}
            href={TERMS_URL}
            rel="noopener noreferrer"
            target="_blank"
          >
            Read the Terms
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </li>
        <li>
          <a
            className={`${textLinkClass} underline`}
            href={PRIVACY_URL}
            rel="noopener noreferrer"
            target="_blank"
          >
            Read the Privacy Notice
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </li>
      </ul>
      <form action={agreeAction} className="space-y-3">
        <input name="account" type="hidden" value={person?.id ?? ""} />
        <input name="returnTo" type="hidden" value={returnTo ?? ""} />
        <button className={primaryButtonClass} type="submit">
          Agree
        </button>
      </form>
      {deleteHref ? (
        <p className="text-body-sm text-muted-foreground">
          Not ready to agree? You can{" "}
          <a className={`${textLinkClass} underline`} href={deleteHref}>
            delete your account
          </a>{" "}
          or sign out without agreeing.
        </p>
      ) : (
        <p className="text-body-sm text-muted-foreground">
          Not ready to agree? You can sign out without agreeing.
        </p>
      )}
      <form action={signOutThisDeviceAction}>
        <input name="account" type="hidden" value={person?.id ?? ""} />
        <input name={SESSION_MARK_FIELD} type="hidden" value={mark} />
        <button className={`${textLinkClass} text-body-sm`} type="submit">
          Sign out instead
        </button>
      </form>
    </AuthShell>
  );
}
