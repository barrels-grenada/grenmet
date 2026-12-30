import { KeyRound, Smartphone } from "@barrelsgd/ui/lib/icons";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { loadSecurity } from "@/app/security/actions";
import { AddPasswordForm } from "@/app/security/password/add-password-form";
import { AccountPage } from "@/components/account-page";
import { textLinkClass } from "@/components/form-styles";
import { env } from "@/env";
import { authPageUrl } from "@/lib/auth-links";
import { ownOrigin } from "@/lib/passkeys";
import { mayAddPasskey } from "@/lib/passkeys-api";
import { STANDALONE_PASSWORD_LENGTH } from "@/lib/password-strength";
import { reportError } from "@/lib/report-error";
import { requireSessionDetails } from "@/lib/session";

export const metadata: Metadata = { title: "Choose a quick way back in" };
export const dynamic = "force-dynamic";

const NEXT = "/work?new=1" as Route;

const CHOICE =
  "border-border hover:bg-muted focus-visible:ring-ring flex min-h-20 items-center gap-4 rounded-2xl border p-4 focus-visible:ring-2 focus-visible:outline-none md:p-5";

function ChoiceBody({
  children,
  icon,
  title,
}: {
  readonly children: ReactNode;
  readonly icon: ReactNode;
  readonly title: string;
}) {
  return (
    <>
      <span
        aria-hidden="true"
        className="bg-primary/10 text-primary flex size-11 shrink-0 items-center justify-center rounded-full [&_svg]:size-5"
      >
        {icon}
      </span>
      <span className="min-w-0">
        <span className="text-foreground block font-semibold">{title}</span>
        <span className="text-muted-foreground block text-sm">{children}</span>
      </span>
    </>
  );
}

interface PageProps {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Step 3 of 4 for a new member of staff. Nobody has to choose: emailed codes go on
 * working. Somebody who has a password or a passkey already is not asked. The
 * passkey is offered only where the API lets this account add one.
 */
export default async function WayBackInPage({ searchParams }: PageProps) {
  const session = await requireSessionDetails("/welcome/work");
  const [security, passkeys] = await Promise.all([
    loadSecurity().catch((error: unknown) => {
      reportError(error, "account-way-back-in");
      return null;
    }),
    mayAddPasskey(session.access_token),
  ]);
  if (!security || security.has_password || passkeys === "has-one") {
    redirect(NEXT);
  }

  const page = {
    current: "organisations",
    step: "Step 3 of 4",
  } as const;

  if ((await searchParams).way === "password") {
    return (
      <AccountPage
        {...page}
        description={`At least ${STANDALONE_PASSWORD_LENGTH} characters. A few words together works well.`}
        title="Choose your password"
      >
        <AddPasswordForm
          doneHref={NEXT}
          email={session.user.email}
          minLength={STANDALONE_PASSWORD_LENGTH}
          proofFresh={security.password_proof_fresh ?? false}
        />
        <Link className={textLinkClass} href="/welcome/work">
          Back
        </Link>
      </AccountPage>
    );
  }

  const passkeyUrl = `${authPageUrl("/passkeys/new")}?${new URLSearchParams({
    returnTo: `${ownOrigin(env.ACCOUNT_APP_URL)}${NEXT}`,
  })}`;
  return (
    <AccountPage
      {...page}
      description="Choose one. You can change it later in your account."
      title="Choose a quick way back in"
    >
      <div className="grid gap-3 md:grid-cols-2">
        {passkeys === "yes" ? (
          <a className={CHOICE} href={passkeyUrl}>
            <ChoiceBody icon={<Smartphone />} title="This device">
              Your face, finger or screen lock. Fastest, and nothing to
              remember.
            </ChoiceBody>
          </a>
        ) : null}
        <Link className={CHOICE} href={"/welcome/work?way=password" as Route}>
          <ChoiceBody icon={<KeyRound />} title="A password">
            Works on any computer. Some jobs also need an authenticator app.
          </ChoiceBody>
        </Link>
      </div>
      <Link className={textLinkClass} href={NEXT}>
        Not now, keep sending me codes
      </Link>
    </AccountPage>
  );
}
