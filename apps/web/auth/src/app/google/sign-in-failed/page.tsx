import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { Metadata } from "next";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { RESTORE_PATH } from "@/lib/closed-account";
import type { GoogleSignInFailure } from "@/lib/google-failure";
import { parseGoogleFailure } from "@/lib/google-failure";
import { SIGN_IN_HREF } from "@/lib/sign-in-links";

export const metadata: Metadata = {
  title: "Google sign-in — Barrels account",
};

interface PageProps {
  searchParams: Promise<{ reason?: string | string[] }>;
}

type ButtonVariant = NonNullable<
  Parameters<typeof buttonVariants>[0]
>["variant"];

interface Action {
  readonly href: string;
  readonly label: string;
  readonly variant: ButtonVariant;
}

const CREATE: Action = {
  href: SIGN_IN_HREF,
  label: "Create an account with email",
  variant: "default",
};
const SIGN_IN: Action = {
  // The email-first screen signs in a passwordless person too; the password form is not the default.
  href: SIGN_IN_HREF,
  label: "Sign in with email",
  variant: "outline",
};
const GOOGLE: Action = {
  href: "/google/start",
  label: "Try Google again",
  variant: "outline",
};

const RESTORE: Action = {
  href: RESTORE_PATH,
  label: "Restore your account",
  variant: "default",
};

const START_AGAIN: Action = {
  href: "/google/start",
  label: "Start Google sign-in again",
  variant: "default",
};

const COPY: Record<GoogleSignInFailure, { title: string; body: string }> = {
  cancelled: {
    title: "You cancelled Google sign-in",
    body: "You cancelled Google sign-in. Nothing changed.",
  },
  expired: {
    title: "That Google sign-in expired",
    body: "That Google sign-in expired, or started in another browser. Start again from this browser.",
  },
  domain: {
    title: "Google can't confirm your organisation",
    body: "Google can't confirm that this email belongs to your organisation. Sign in with your email instead.",
  },
  mismatch: {
    title: "That Google email doesn't match",
    body: "That Google email doesn't match your Barrels account.",
  },
  "no-account": {
    title: "No active Barrels account matches that Google email",
    body: "A new Google email creates an account on the spot, so this one is switched off or cannot be used. Sign in with your email if you already have an account, or create one with your email.",
  },
  closed: {
    title: "This account is closed",
    body: "It was deleted a short while ago, so nobody can sign in to it. Its details are still kept, and you can bring it back.",
  },
  failed: {
    title: "Google sign-in did not complete",
    body: "Nothing was changed on your account. Try Google again, or use your email instead.",
  },
};

/** The next step comes first: create for a new email, try Google again otherwise. */
const ACTIONS: Record<GoogleSignInFailure, readonly Action[]> = {
  cancelled: [START_AGAIN, { ...SIGN_IN, variant: "outline" }],
  expired: [START_AGAIN, { ...SIGN_IN, variant: "outline" }],
  domain: [{ ...SIGN_IN, variant: "default" }],
  mismatch: [{ ...SIGN_IN, variant: "default" }],
  "no-account": [{ ...CREATE, variant: "default" }, SIGN_IN, GOOGLE],
  closed: [RESTORE, { ...SIGN_IN, label: "Use another account" }],
  failed: [
    { ...GOOGLE, variant: "default" },
    SIGN_IN,
    { ...CREATE, variant: "outline" },
  ],
};

/**
 * Shown after the Google callback refuses or fails. The only input is the fixed
 * `reason` value; nothing from Google or the API is echoed back.
 */
export default async function GoogleSignInFailedPage({
  searchParams,
}: PageProps) {
  const params = await searchParams;
  // A repeated `reason` is not one of ours: the generic page.
  const reason = parseGoogleFailure(
    typeof params.reason === "string" ? params.reason : null
  );
  const copy = COPY[reason];

  return (
    <AuthShell>
      <AuthHeading title={copy.title}>{copy.body}</AuthHeading>
      <div className="flex flex-col gap-3">
        {ACTIONS[reason].map((action) => (
          <a
            className={cn(
              buttonVariants({ variant: action.variant }),
              "h-11 w-full"
            )}
            href={action.href}
            key={action.label}
          >
            {action.label}
          </a>
        ))}
      </div>
    </AuthShell>
  );
}
