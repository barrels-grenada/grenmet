import "server-only";
import type { NotificationPreferencePublic } from "@barrelsgd/api-client";
import { notificationPreferencePublicSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";

const PREFERENCES_PATH = "/notifications/preferences";
const parser = {
  parse: (payload: unknown) =>
    notificationPreferencePublicSchema.array().parse(payload),
};

/**
 * The signed-in person's bell and email choice for each notification they can
 * receive (the API lists only those, #2362), read on the server with their app
 * token. Any failure throws; the page decides what to show.
 */
export function getMyNotificationPreferences(
  accessToken: string
): Promise<NotificationPreferencePublic[]> {
  return authApiFetch(getAuthConfig(), PREFERENCES_PATH, parser, {
    accessToken,
  });
}
