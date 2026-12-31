import {
  getSafeLocalReturnTo,
  readSessionCookie,
  sessionAccountId,
} from "@barrelsgd/auth/server";
import { SignInNotFinished } from "@barrelsgd/ui/components/sign-in-not-finished";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { isEditorPage } from "../../../lib/another-site";
import { getAuthConfig } from "../../../lib/auth-config";

export const metadata: Metadata = {
  title: "Sign in | GMS content",
  description: "Sign in to GMS content with your Barrels account.",
};

const WHO_GIVES_ACCESS =
  "A system administrator gives access to GMS content, as Writer or Publisher.";

export const dynamic = "force-dynamic";

/**
 * Whose session this browser holds; null when nobody is signed in. `unknown` in an
 * outage: starting a sign-in then could go round in circles.
 */
async function signedInAccount(): Promise<string | "unknown" | null> {
  const config = getAuthConfig();
  const token = await readSessionCookie(config);
  if (!token) return null;
  return await sessionAccountId(config, token, { background: true }).catch(
    () => "unknown"
  );
}

/** Signed in, and the editor still refused: signing in again would change nothing. */
function NoAccess({ account }: { account: string }) {
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
      <div className="space-y-2">
        <p className="text-muted-foreground text-sm font-medium">GMS content</p>
        <h1 className="text-foreground text-2xl font-semibold text-balance">
          We could not open the editor for this account
        </h1>
        <p className="text-muted-foreground text-pretty">{WHO_GIVES_ACCESS}</p>
      </div>
      <Button
        className="w-full"
        nativeButton={false}
        render={<a href="/admin">Try again</a>}
        size="touch"
      />
      <form action="/auth/logout" method="post">
        <input name="account" type="hidden" value={account} />
        <Button className="w-full" size="touch" type="submit" variant="outline">
          Sign out
        </Button>
      </form>
    </div>
  );
}

/**
 * Single sign-on (ADR-0017), without a page in between: a signed-out visit goes
 * straight on to auth.barrels.gd and comes back to the editor. It stops here only when
 * starting again would loop: after a hand-off that failed (`sign_in=expired`), and for
 * a signed-in account that the editor does not admit.
 */
export default async function SignIn({
  searchParams,
}: {
  searchParams: Promise<{ sign_in?: string; returnTo?: string | string[] }>;
}) {
  const { sign_in: signIn, returnTo } = await searchParams;
  const local = typeof returnTo === "string" && getSafeLocalReturnTo(returnTo);
  const editor = local && isEditorPage(local) ? local : "/admin";
  const start = `/auth/start?${new URLSearchParams({ returnTo: editor })}`;
  const failed = signIn === "expired";
  const account = failed ? null : await signedInAccount();
  if (!(failed || account)) redirect(start as Route);
  return (
    <main
      className="flex min-h-dvh flex-col justify-center p-6"
      id="main-content"
    >
      {account ? (
        <NoAccess account={account === "unknown" ? "" : account} />
      ) : (
        <SignInNotFinished
          app="GMS content"
          help={WHO_GIVES_ACCESS}
          retryHref={start}
        />
      )}
    </main>
  );
}
