import "server-only";

import { hrGetMyWork } from "@barrelsgd/api-client";
import { getEffectiveAccess, readSessionCookie } from "@barrelsgd/auth/server";
import { env } from "@/env";
import { listAccountApps } from "@/lib/account-apps";
import { bearerClient } from "@/lib/account-organisations";
import type { GalleryTile } from "@/lib/app-gallery";
import { galleryTile } from "@/lib/app-gallery";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/** Where the person works now, as names; an empty list is not an error. */
export function listMyWork(accessToken: string) {
  return hrGetMyWork({ client: bearerClient(accessToken) }).unwrap();
}

export interface WorkApp extends GalleryTile {
  readonly href: string;
}

/** The apps the person has through their work: given, so there is no "Leave". */
export async function listWorkApps(): Promise<readonly WorkApp[]> {
  try {
    const token = await readSessionCookie(getAuthConfig());
    const apps = token ? await listAccountApps(token) : [];
    // An app that is not set up here keeps its local address: not a link for the web.
    const { protocol } = new URL(env.ACCOUNT_APP_URL);
    return apps
      .filter((app) => app.joined && !app.can_leave)
      .filter((app) => URL.parse(app.url)?.protocol === protocol)
      .map((app) => ({ ...galleryTile(app, {}), href: app.url }));
  } catch (error) {
    reportError(error, "account-work-apps");
    return [];
  }
}

/** The person's permission keys; null when they could not be read. */
export async function readWorkAccess(accessToken: string) {
  try {
    return await getEffectiveAccess(getAuthConfig(), accessToken);
  } catch (error) {
    reportError(error, "account-work-access");
    return null;
  }
}
