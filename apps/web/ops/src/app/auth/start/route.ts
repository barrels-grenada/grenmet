import { signInOrUnlock } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";

/** Single sign-on (ADR-0017): sign in through auth.barrels.gd. A locked session is unlocked instead. */
export function GET(request: NextRequest) {
  return signInOrUnlock(getAuthConfig(), request, "/auth/unlock");
}
