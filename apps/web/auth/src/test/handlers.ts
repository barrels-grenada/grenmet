import { HttpResponse, http } from "msw";
import { server } from "./msw-server";

const BASE = "http://localhost:8000/api/v1";
const ACCESS_TOKEN = `${BASE}/auth/sessions/access-token`;
const LOGOUT = `${BASE}/auth/sessions/logout`;
const LOGOUT_ALL = `${BASE}/auth/sessions/logout-all`;

const SESSION_SUCCESS = {
  session_token: "tok_test_abc123",
  session_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  access_token: "at_test_abc123",
  access_token_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  token_type: "bearer" as const,
  session: {
    id: "00000000-0000-4000-8000-000000000001",
    user_id: "00000000-0000-4000-8000-000000000002",
    app_name: null,
    client_type: "web",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    last_used_at: new Date().toISOString(),
    revoked_at: null,
  },
  user: {
    id: "00000000-0000-4000-8000-000000000002",
    email: "jane@example.com",
    full_name: "Jane Smith",
    is_active: true,
    is_superuser: false,
  },
};

export const signInSuccess = http.post(`${BASE}/auth/sessions`, () =>
  HttpResponse.json(SESSION_SUCCESS)
);

export const signInMalformedResponse = http.post(`${BASE}/auth/sessions`, () =>
  HttpResponse.json({
    ...SESSION_SUCCESS,
    session_expires_at: "2026-09-20T19:13:54+0000",
  })
);

export const signInBadCredentials = http.post(`${BASE}/auth/sessions`, () =>
  HttpResponse.json({ detail: "Incorrect email or password" }, { status: 400 })
);

export const signInMfaRequired = http.post(`${BASE}/auth/sessions`, () =>
  HttpResponse.json(
    { detail: "Two-factor authentication code required or invalid" },
    { status: 400 }
  )
);

export const signInAwaitingApproval = http.post(`${BASE}/auth/sessions`, () =>
  HttpResponse.json(
    { detail: "Your registration is awaiting administrator approval" },
    { status: 403 }
  )
);

export const signInClosedAccount = http.post(`${BASE}/auth/sessions`, () =>
  HttpResponse.json(
    {
      code: "account_closed",
      detail: "This account is closed.",
      restorable_until: "2027-01-31T02:30:00Z",
    },
    { status: 403 }
  )
);

export const signInServiceDown = http.post(`${BASE}/auth/sessions`, () =>
  HttpResponse.error()
);

/** The account that the browser's session cookie belongs to. */
export function signedInAs(id: string) {
  return http.post(ACCESS_TOKEN, () =>
    HttpResponse.json({
      ...SESSION_SUCCESS,
      user: { ...SESSION_SUCCESS.user, id },
    })
  );
}

/** The auth service does not name an account: the session ended, or an outage. */
export function sessionUnknown(status: number) {
  return http.post(ACCESS_TOKEN, () =>
    HttpResponse.json({ detail: "No" }, { status })
  );
}

/**
 * Lets every kind of sign-out succeed and lists which ran: "one" is this device,
 * "app" an end without the word of a person.
 */
export function watchSignOut(): ("all" | "app" | "one")[] {
  const ended: ("all" | "app" | "one")[] = [];
  server.use(
    http.post(LOGOUT_ALL, () => {
      ended.push("all");
      return HttpResponse.json({ message: "Logged out" });
    }),
    http.post(LOGOUT, async ({ request }) => {
      const body = (await request.json()) as { this_device?: boolean };
      ended.push(body.this_device ? "one" : "app");
      return HttpResponse.json({ message: "Logged out" });
    })
  );
  return ended;
}

export const signOutDown = http.post(LOGOUT, () => HttpResponse.error());

export const signOutAllFailure = http.post(LOGOUT_ALL, () =>
  HttpResponse.json({ detail: "Unavailable" }, { status: 503 })
);

export const resetSuccess = http.post(`${BASE}/auth/password/reset`, () =>
  HttpResponse.json({
    email: "jane@example.com",
    message: "Password updated",
    password_ready: true,
  })
);

export const resetBadLink = http.post(`${BASE}/auth/password/reset`, () =>
  HttpResponse.json(
    { detail: "Link expired or already used. Request a new link." },
    { status: 400 }
  )
);
