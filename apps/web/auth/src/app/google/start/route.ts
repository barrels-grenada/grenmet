import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { hostCookieDeletion, hostCookieName } from "@/lib/host-cookie";
import { googleStart, modernCookieOptions } from "@/lib/modern-auth";
import { reportError } from "@/lib/report-error";
import { getSafeReturnTo } from "@/lib/return-to";
import { currentTermsVersions } from "@/lib/terms-versions";

export async function GET(request: NextRequest) {
  const binding = randomBytes(32).toString("hex");
  try {
    const versions = await currentTermsVersions();
    const result = await googleStart({
      browser_binding: createHash("sha256").update(binding).digest("hex"),
      // Continuing with Google is the agreement (#3419); a new account needs these versions.
      ...versions,
    });
    const jar = await cookies();
    jar.set(hostCookieName("google_binding"), binding, modernCookieOptions);
    // Same allow-list as password sign-in, e.g. back to /continue for SSO.
    const returnTo = getSafeReturnTo(
      request.nextUrl.searchParams.get("returnTo")
    );
    if (returnTo)
      jar.set(hostCookieName("google_return"), returnTo, modernCookieOptions);
    else jar.delete(hostCookieDeletion("google_return"));
    return NextResponse.redirect(result.authorization_url);
  } catch (error) {
    reportError(error, "auth-google");
    return new NextResponse(
      "Google sign-in is unavailable. Please use email login or contact your administrator.",
      { status: 503 }
    );
  }
}
