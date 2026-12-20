import { startAppSignIn } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";

/** Sign in through the one front door (auth.barrels.gd); `?returnTo=/local/path`. */
export function GET(request: NextRequest) {
  return startAppSignIn(getAuthConfig(), request);
}
