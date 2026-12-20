import { Button } from "@barrelsgd/ui/components/ui/button";
import type { ReauthReturnPath } from "@/lib/reauth";
import { REAUTH_RETURN_FIELD } from "@/lib/reauth";

/**
 * A fresh sign-in that also satisfies the authenticator check (#2366). It
 * posts to `/auth/reauth`, which ends every session first: `/auth/start` alone
 * would reuse the auth.barrels.gd session and hand the same sign-in back.
 */
export function SignInAgainForm({
  label,
  returnTo,
}: {
  readonly label: string;
  readonly returnTo: ReauthReturnPath;
}) {
  return (
    <form action="/auth/reauth" method="post">
      <input name={REAUTH_RETURN_FIELD} type="hidden" value={returnTo} />
      <Button className="min-h-11 px-5" type="submit" variant="outline">
        {label}
      </Button>
    </form>
  );
}
