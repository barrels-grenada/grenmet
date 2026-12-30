import {
  continueAsSignedIn,
  signInAsAnotherPerson,
} from "@/app/who-is-signing-in/actions";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import {
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/form-styles";

interface WhoIsSigningInProps {
  /** The account's id: the answer counts for this account only. */
  readonly account: string;
  readonly name: string;
  readonly returnTo: string | null;
}

/** Plain forms, so the question works with scripts off. */
export function WhoIsSigningIn({
  account,
  name,
  returnTo,
}: WhoIsSigningInProps) {
  return (
    <AuthShell>
      <AuthHeading title={`Continue as ${name}`}>
        {name} is already signed in on this device. If that is not you, use
        another account.
      </AuthHeading>
      <div className="grid gap-3">
        <form action={continueAsSignedIn}>
          <input name="account" type="hidden" value={account} />
          <input name="returnTo" type="hidden" value={returnTo ?? ""} />
          <button
            className={`${primaryButtonClass} wrap-anywhere`}
            type="submit"
          >
            Continue as {name}
          </button>
        </form>
        <form action={signInAsAnotherPerson}>
          <input name="account" type="hidden" value={account} />
          <input name="returnTo" type="hidden" value={returnTo ?? ""} />
          <button className={secondaryButtonClass} type="submit">
            Use another account
          </button>
        </form>
      </div>
    </AuthShell>
  );
}
