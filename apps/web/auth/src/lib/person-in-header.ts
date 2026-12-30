import "server-only";

import { profileImagePublicSchema } from "@barrelsgd/api-client";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
} from "@barrelsgd/auth/server";
import { getAuthConfig } from "./auth-config";
import { isAuthApiError, readSessionCookie } from "./session";

/** Ended (401), refused (403), or a cookie that holds no session (422). */
const NOBODY = new Set([401, 403, 422]);
const NO_PHOTO = new Set([401, 403, 404]);
const PHOTO_TIMEOUT_MS = 5000;
const SPACES = /\s+/u;

/**
 * This browser's session, only looked at: `background` keeps the visit to a public
 * page from counting as activity, so it can never hold a sign-in open (ADR-0086).
 */
async function look() {
  const sessionToken = await readSessionCookie();
  if (!sessionToken) return null;
  try {
    return await exchangeSessionForAccessToken(getAuthConfig(), sessionToken, {
      background: true,
    });
  } catch (error) {
    if (isAuthApiError(error) && NOBODY.has(error.status)) return null;
    throw error;
  }
}

export interface PersonInHeader {
  readonly initials: string;
  readonly name: string;
  readonly photo: boolean;
}

function firstLetter(word: string | undefined): string {
  return Array.from(word ?? "")[0]?.toUpperCase() ?? "";
}

/**
 * The words of the name, or none. An account made without one was given the part
 * of its email before the @ as a first name, and that is not for a public page.
 */
function nameWords(fullName: string, email: string): string[] {
  const name = fullName.trim();
  const [address = ""] = email.trim().split("@");
  // The API keeps the first 100 characters of it.
  if (name.toLowerCase() === address.slice(0, 100).trim().toLowerCase()) {
    return [];
  }
  return name.split(SPACES).filter(Boolean);
}

/**
 * The first name, initials and whether there is a photo. Never the email, a part of
 * it, or an id. Without a name the initials are empty: the bar shows a plain icon.
 */
export async function personInHeader(): Promise<PersonInHeader | null> {
  const session = await look();
  if (!session) return null;
  const { email, full_name: fullName } = session.user;
  const words = nameWords(fullName, email);
  return {
    initials: words.slice(0, 2).map(firstLetter).join(""),
    name: words[0] ?? "Your account",
    photo: await hasPhoto(session.access_token),
  };
}

/** Any failure reads as no photo: the initials stand in, and the bar stays. */
function hasPhoto(accessToken: string): Promise<boolean> {
  return authApiFetch(
    getAuthConfig(),
    "/profile-images/me",
    profileImagePublicSchema,
    { accessToken, background: true }
  ).then(
    () => true,
    () => false
  );
}

/** The signed-in person's own small photo, or null. */
export async function photoInHeader(): Promise<Response | null> {
  const session = await look();
  if (!session) return null;
  const { authApiBaseUrl, authApiPrefix } = getAuthConfig();
  const signal = AbortSignal.timeout(PHOTO_TIMEOUT_MS);
  // The API answers with a short-lived storage link. It is followed by hand, so
  // that no header meant for the API ever reaches the storage host.
  const link = await fetch(
    `${authApiBaseUrl}${authApiPrefix}/profile-images/me/image?size=256`,
    {
      cache: "no-store",
      headers: { authorization: `Bearer ${session.access_token}` },
      redirect: "manual",
      signal,
    }
  );
  const address = link.headers.get("location");
  if (NO_PHOTO.has(link.status)) return null;
  if (!address) throw new Error(`Photo link answered ${link.status}`);
  const image = await fetch(address, { cache: "no-store", signal });
  const type = image.headers.get("content-type") ?? "";
  if (!(image.ok && image.body && type.startsWith("image/"))) {
    throw new Error(`Photo storage answered ${image.status}`);
  }
  return new Response(image.body, { headers: { "Content-Type": type } });
}
