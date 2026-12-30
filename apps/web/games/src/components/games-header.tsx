import { HeaderAccount } from "@barrelsgd/ui/components/header-account";
import { SharedHeader } from "@barrelsgd/ui/components/shared-header";
import { env, signInUrl } from "@/env";

/**
 * The shared Barrels header (ADR-0087). This site is static, so the corner asks
 * the sign-in site who is here and shows Sign in until it knows. Bingo is open to
 * play and view, and anything saved or scored will need an account.
 */
export function GamesHeader({ returnPath = "/" }: { returnPath?: string }) {
  return (
    <SharedHeader
      account={
        <HeaderAccount
          accountUrl={env.ACCOUNT_APP_URL}
          authUrl={env.AUTH_APP_URL}
          signInHref={signInUrl(env, returnPath)}
        />
      }
      brand={{ appName: "Games", kind: "app" }}
      className="border-border border-b"
    />
  );
}
