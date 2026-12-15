import "server-only";

import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { env } from "./env";
import { hostCookieName } from "./host-cookie";

/**
 * The browser that asked for an emailed code keeps a random value in a cookie
 * (#3976). Its digest is stored with the code at the API, so the code email's
 * Continue link signs in only this browser: opened on another device it is
 * refused and spends nothing. The value never leaves this cookie and the API call.
 * It lives as long as the code (10 minutes) and is cleared on a finished sign-in.
 */
export const CODE_BROWSER_COOKIE = "code_browser";
export const CODE_RETURN_COOKIE = "code_return_to";

const CODE_SECONDS = 10 * 60;

function options(maxAge: number) {
  return {
    httpOnly: true,
    maxAge,
    path: "/",
    sameSite: "lax" as const,
    secure: env.NODE_ENV === "production",
  };
}

/** A fresh nonce for this code request; also remembers where sign-in started. */
export async function startCodeBrowser(
  returnTo: string | null
): Promise<string> {
  const nonce = randomBytes(32).toString("base64url");
  const store = await cookies();
  store.set(hostCookieName(CODE_BROWSER_COOKIE), nonce, options(CODE_SECONDS));
  store.set(
    hostCookieName(CODE_RETURN_COOKIE),
    returnTo ?? "",
    options(CODE_SECONDS)
  );
  return nonce;
}

export async function readCodeBrowser(): Promise<{
  nonce: string | null;
  returnTo: string | null;
}> {
  const store = await cookies();
  return {
    nonce: store.get(hostCookieName(CODE_BROWSER_COOKIE))?.value || null,
    returnTo: store.get(hostCookieName(CODE_RETURN_COOKIE))?.value || null,
  };
}

export async function clearCodeBrowser(): Promise<void> {
  const store = await cookies();
  store.set(hostCookieName(CODE_BROWSER_COOKIE), "", options(0));
  store.set(hostCookieName(CODE_RETURN_COOKIE), "", options(0));
}
