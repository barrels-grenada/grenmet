import { randomUUID } from "node:crypto";
import {
  completeAppSignIn,
  keepAppSession,
  startAppSignIn,
} from "@barrelsgd/auth/server";
import { HttpResponse, http } from "msw";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { AUTH, ACCOUNT, jar } = vi.hoisted(() => {
  vi.stubEnv("ACCOUNT_APP_URL", "https://account.test");
  vi.stubEnv("ACCOUNT_SSO_ENABLED", "true");
  return {
    ACCOUNT: "https://account.test",
    AUTH: "https://auth.test",
    /** The cookies that this browser holds for the auth app. */
    jar: new Map<string, string>(),
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = jar.get(name);
      return value ? { value } : undefined;
    },
    set: (name: string, value: string) => jar.set(name, value),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ unstable_noStore: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("redirect"), { url });
  },
}));

import { signInAction } from "@/app/actions";
import ContinuePage from "@/app/continue/page";
import Home from "@/app/page";
import { signInAsAnotherPerson } from "@/app/who-is-signing-in/actions";
import { server } from "./msw-server";

const API = "http://localhost:8000/api/v1/auth";
const ANN = "00000000-0000-4000-8000-00000000000a";
const BEN = "00000000-0000-4000-8000-00000000000b";
const EMAILS: Record<string, string> = {
  [ANN]: "ann@example.com",
  [BEN]: "ben@example.com",
};
const ACCOUNT_CONFIG = {
  appName: "account",
  authApiBaseUrl: "http://localhost:8000",
  authApiPrefix: "/api/v1",
  authAppUrl: AUTH,
  sessionCookieName: "account_session",
};
const MAX_STEPS = 10;

const NOW = new Date().toISOString();
const LATER = new Date(Date.now() + 86_400_000).toISOString();

/** The sessions the API knows, by token, with the account of each. */
let sessions: Map<string, string>;
/** The account app's own session cookie in this browser. */
let accountCookies: Map<string, string>;

function sessionOf(id: string) {
  const token = `session-${randomUUID()}`;
  sessions.set(token, id);
  return { ...tokenFor(id), session_token: token };
}

function tokenFor(id: string) {
  return {
    access_token: `access-${id}`,
    access_token_expires_at: LATER,
    session: {
      client_type: "web",
      created_at: NOW,
      expires_at: LATER,
      id,
      last_used_at: NOW,
      updated_at: NOW,
      user_id: id,
    },
    session_expires_at: LATER,
    user: {
      email: EMAILS[id],
      full_name: "",
      id,
      is_active: true,
      is_superuser: false,
    },
  };
}

interface Body {
  code: string;
  email: string;
  session_token: string;
}
const refused = () => HttpResponse.json({ detail: "No" }, { status: 401 });

beforeEach(() => {
  sessions = new Map();
  jar.clear();
  jar.set("auth_session", sessionOf(BEN).session_token);
  accountCookies = new Map([["account_session", sessionOf(BEN).session_token]]);
  const codes = new Map<string, string>();
  server.use(
    http.post(`${API}/sessions/access-token`, async ({ request }) => {
      const id = sessions.get(((await request.json()) as Body).session_token);
      return id ? HttpResponse.json(tokenFor(id)) : refused();
    }),
    http.post(`${API}/sessions/logout`, async ({ request }) => {
      sessions.delete(((await request.json()) as Body).session_token);
      return HttpResponse.json({ message: "Logged out" });
    }),
    http.post(`${API}/sessions`, async ({ request }) => {
      const { email } = (await request.json()) as Body;
      return HttpResponse.json(sessionOf(email === EMAILS[ANN] ? ANN : BEN));
    }),
    http.get(`${API}/users/me/terms`, () =>
      HttpResponse.json({
        needs_acceptance: false,
        privacy_version: "1",
        terms_version: "1",
      })
    ),
    http.post(`${API}/apps/account/handoff`, async ({ request }) => {
      const id = sessions.get(((await request.json()) as Body).session_token);
      if (!id) return refused();
      const code = `code-${codes.size}`;
      codes.set(code, id);
      return HttpResponse.json({
        callback_url: `${ACCOUNT}/auth/callback`,
        code,
      });
    }),
    http.post(`${API}/apps/account/handoff/redeem`, async ({ request }) => {
      const id = codes.get(((await request.json()) as Body).code);
      return id ? HttpResponse.json(sessionOf(id)) : refused();
    })
  );
});

/** Where a page or an action of the auth app sends the browser. */
async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const { url } = error as { url?: string };
    if (url) return url;
    throw error;
  }
  throw new Error("The browser stays on a page of the auth app");
}

async function visitAccountApp(url: URL): Promise<string | null> {
  const cookie = [...accountCookies].map((pair) => pair.join("=")).join("; ");
  const request = new NextRequest(url, {
    headers: { cookie, host: url.host },
  });
  let answer: Response;
  if (url.pathname === "/auth/start") {
    // As the account app's own route does.
    answer =
      (await keepAppSession(ACCOUNT_CONFIG, request)) ??
      startAppSignIn(ACCOUNT_CONFIG, request);
  } else if (url.pathname === "/auth/callback") {
    answer = await completeAppSignIn(ACCOUNT_CONFIG, request, {
      clientSecret: "test-only",
    });
  } else {
    return null;
  }
  for (const line of answer.headers.getSetCookie()) {
    const [pair = ""] = line.split(";", 1);
    const at = pair.indexOf("=");
    accountCookies.set(pair.slice(0, at), pair.slice(at + 1));
  }
  return answer.headers.get("location");
}

/** Follows the browser until a page of the account app opens. */
async function follow(first: string): Promise<string> {
  let url = new URL(first, AUTH);
  for (let step = 0; step < MAX_STEPS; step += 1) {
    if (url.origin === ACCOUNT) {
      const next = await visitAccountApp(url);
      if (!next) return url.href;
      url = new URL(next, url);
    } else {
      const props = {
        searchParams: Promise.resolve(Object.fromEntries(url.searchParams)),
      };
      const Page = url.pathname === "/continue" ? ContinuePage : Home;
      url = new URL(await redirectOf(() => Page(props)), url);
    }
  }
  throw new Error("The browser never arrives");
}

const accountShown = () =>
  sessions.get(accountCookies.get("account_session") ?? "");

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

describe("the account home after signing in", () => {
  it("belongs to the person who chose another account and signed in", async () => {
    expect(
      await redirectOf(() => signInAsAnotherPerson(form({ account: BEN })))
    ).toBe("/");
    const onward = await redirectOf(() =>
      signInAction(
        { email: "", error: null, next: null },
        form({ email: "ann@example.com", password: "test-only" })
      )
    );
    expect(await follow(onward)).toBe(`${ACCOUNT}/`);
    expect(accountShown()).toBe(ANN);
  });

  it("opens for the person who is signed in and has the account open already", async () => {
    const open = new Map(accountCookies);
    const before = sessions.size;
    for (const _visit of [1, 2, 3]) {
      expect(await follow("/")).toBe(`${ACCOUNT}/`);
    }
    expect(accountShown()).toBe(BEN);
    // No second session and no sign-in begun: each would show under "Your devices".
    expect(sessions.size).toBe(before);
    expect(accountCookies).toEqual(open);
  });

  it("signs in again when the session of the account app has ended", async () => {
    sessions.delete(accountCookies.get("account_session") ?? "");
    expect(await follow("/")).toBe(`${ACCOUNT}/`);
    expect(accountShown()).toBe(BEN);
  });
});
