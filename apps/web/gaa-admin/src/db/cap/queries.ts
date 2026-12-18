import "server-only";
import { gmsCataloguePublicSchema } from "@barrelsgd/api-client";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@/lib/server-session";

async function accessToken() {
  const session = await readSessionCookie();
  if (!session) throw new Error("Sign in to read the GMS catalogue.");
  return (await exchangeSessionForAccessToken(session)).access_token;
}

/** The GMS hazard list, parish geocodes and product and colour rules (cap.alert.read). */
export async function loadGmsCatalogue() {
  return authApiFetch("/cap/gms-catalogue", gmsCataloguePublicSchema, {
    accessToken: await accessToken(),
    cache: "no-store",
  });
}
