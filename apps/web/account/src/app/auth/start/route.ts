import { keepAppSession, startAppSignIn } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";

/**
 * Single sign-on (ADR-0017): sign in through auth.barrels.gd. Auth's own links here name
 * their person, who goes straight on when this app is open for them already.
 */
export async function GET(request: NextRequest) {
  const config = getAuthConfig();
  return (
    (await keepAppSession(config, request)) ?? startAppSignIn(config, request)
  );
}
