import { signOutResponse } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";

/** Sign out, as in every Barrels app: this device, with all that was opened on it. */
export function POST(request: NextRequest) {
  return signOutResponse(getAuthConfig(), request);
}
