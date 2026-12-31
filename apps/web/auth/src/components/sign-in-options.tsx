import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  quietActionClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { GoogleMark } from "@/components/google-mark";
import { signInPath } from "@/lib/sign-in-links";

const GOOGLE_LABEL = "Continue with Google";

/**
 * "Continue with Google". Continuing is the agreement (#3419), so a page shows the
 * agreement line beside it. A plain link: /google/start redirects to Google, so a
 * client-side navigation would fetch a cross-origin redirect (it fails
 * connect-src and CORS rejects it). A full page load goes straight to Google.
 */
export function GoogleSignInLink({ returnTo }: { returnTo: string | null }) {
  return (
    <a
      className={secondaryButtonClass}
      href={signInPath("/google/start", { returnTo })}
    >
      <GoogleMark />
      {GOOGLE_LABEL}
    </a>
  );
}

/**
 * The other ways in, kept behind one small disclosure so the first screen asks
 * a single question (the email). A native <details>: it opens without script.
 * The passkey button is one of them; the email box offers a saved passkey itself.
 */
export function MoreWaysToSignIn({
  passkey,
  passwordHref,
}: {
  passkey?: ReactNode;
  passwordHref: Route;
}) {
  return (
    <details>
      <summary
        className={`${quietActionClass} w-full cursor-pointer list-none [&::-webkit-details-marker]:hidden`}
      >
        More ways to sign in
      </summary>
      <div className="mt-3 space-y-3">
        {passkey}
        <Link className={secondaryButtonClass} href={passwordHref}>
          Sign in with a password
        </Link>
      </div>
    </details>
  );
}
