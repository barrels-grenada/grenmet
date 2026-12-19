import { accountStatusResponse } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";

/** Who is signed in, read by the data request form in the browser (pages stay static). */
export function GET(request: NextRequest) {
  return accountStatusResponse(getAuthConfig(), request);
}
