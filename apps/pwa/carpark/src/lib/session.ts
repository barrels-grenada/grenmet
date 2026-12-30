// Barrels Parking on the shared phone session: the rules are in the kit's phone-session.ts,
// the app gives its name and the API client. docs/web/phone-sign-in-session.md.

import type { SessionLoginResponse } from "@barrelsgd/api-client";
import {
  authLogoutSession,
  authRefreshSession,
  configureApiClient,
  sessionLoginResponseSchema,
} from "@barrelsgd/api-client";
import type { SessionStorageLike } from "@barrelsgd/pwa-kit/lib/phone-session";
import {
  PhoneSession,
  sessionKeys,
} from "@barrelsgd/pwa-kit/lib/phone-session";
import { invalidResponse } from "@/lib/problems";

export type {
  EndReason,
  SessionStorageLike,
  SignedIn,
} from "@barrelsgd/pwa-kit/lib/phone-session";
export { browserLocalStorage } from "@barrelsgd/pwa-kit/lib/phone-session";

const APP = "carpark";

export const {
  business: BUSINESS_STORAGE_KEY,
  fresh: FRESH_SIGN_IN_KEY,
  session: SESSION_STORAGE_KEY,
} = sessionKeys(APP);

/** Validates a sign-in or refresh answer. A response that does not match is a failure. */
export function parseLogin(data: unknown): SessionLoginResponse {
  const parsed = sessionLoginResponseSchema.safeParse(data);
  if (
    !parsed.success ||
    Number.isNaN(Date.parse(parsed.data.access_token_expires_at))
  ) {
    throw invalidResponse();
  }
  return parsed.data;
}

export class AppSession extends PhoneSession<SessionLoginResponse> {
  constructor(options: {
    readonly origin: string;
    readonly storage: SessionStorageLike | null;
    readonly now?: () => number;
  }) {
    super({
      api: {
        connect: (getHeaders) =>
          configureApiClient({ baseURL: options.origin, getHeaders }),
        logout: (session_token, signal) =>
          authLogoutSession({ body: { session_token }, signal }),
        refresh: async (session_token, signal) => {
          const { data } = await authRefreshSession({
            body: { session_token },
            signal,
          });
          return parseLogin(data);
        },
      },
      app: APP,
      now: options.now,
      storage: options.storage,
    });
  }
}
