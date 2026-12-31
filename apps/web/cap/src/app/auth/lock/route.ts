import { sessionLockResponse } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { getAuthConfig } from "@/lib/desk/auth-config";

/** Where this app's session stands, and its unlock (`SignInWatch`, ADR-0086). */
export function POST(request: NextRequest) {
  return sessionLockResponse(getAuthConfig(), request);
}
