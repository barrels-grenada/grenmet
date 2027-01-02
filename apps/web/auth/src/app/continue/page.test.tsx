// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  })
);
const startHandoff = vi.hoisted(() => vi.fn());
const readSessionCookie = vi.hoisted(() => vi.fn());
const exchangeSessionForAccessToken = vi.hoisted(() => vi.fn());
const isAuthApiError = vi.hoisted(() =>
  vi.fn((e: unknown) => typeof (e as { status?: unknown })?.status === "number")
);
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("next/cache", () => ({ unstable_noStore: () => undefined }));
vi.mock("@/lib/session", () => ({
  readSessionCookie,
  exchangeSessionForAccessToken,
  isAuthApiError,
}));
vi.mock("@/lib/handoff", () => ({
  continuePath: ({ app, state }: { app: string; state: string }) =>
    `/continue?app=${app}&state=${state}`,
  parseHandoffRequest: (
    app: string | null,
    state: string | null,
    pkce?: {
      prompt?: string | null;
      codeChallenge?: string | null;
      redirectUri?: string | null;
    }
  ) =>
    app && state && state.length >= 16
      ? {
          app,
          state,
          ...(pkce?.codeChallenge && pkce?.redirectUri
            ? {
                codeChallenge: pkce.codeChallenge,
                redirectUri: pkce.redirectUri,
              }
            : {}),
          ...(pkce?.prompt === "login" ? { promptLogin: true } : {}),
        }
      : null,
  pkceFromQuery: (read: (name: string) => string | null) => ({
    codeChallenge: read("code_challenge"),
    codeChallengeMethod: read("code_challenge_method"),
    redirectUri: read("redirect_uri"),
    prompt: read("prompt"),
  }),
  startHandoff,
  withoutPrompt: ({ app, state }: { app: string; state: string }) => ({
    app,
    state,
  }),
}));
const agreeDestinationForSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/account-links", () => ({
  accountPageUrlFor: (account: string | null, path: string) =>
    `${path}?for=${account}`,
}));
vi.mock("@/lib/terms-api", () => ({ agreeDestinationForSession }));
vi.mock("./actions", () => ({
  continueAsAccount: vi.fn(),
  joinApp: vi.fn(),
  signInAgain: vi.fn(),
}));
vi.mock("@/app/actions", () => ({ signOutThisDeviceAction: vi.fn() }));
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
  AuthHeading: ({
    title,
    children,
  }: {
    title: string;
    children?: React.ReactNode;
  }) => (
    <>
      <h1>{title}</h1>
      <p>{children}</p>
    </>
  ),
}));

import { markOfSession } from "@/lib/session-mark";
import ContinuePage from "./page";

const STATE = "s".repeat(32);
const CONTINUE_BUTTON = /Continue/u;
const NOT_YOUR_FAULT = /not something you did wrong/u;
const SUPPORT_EMAIL = /support@barrels\.gd/u;
const APP_KEY_TEXT = /\(gmsdash\)/u;
const ISNT_AVAILABLE = /isn't available/u;

function page(params: Record<string, string>) {
  return ContinuePage({ searchParams: Promise.resolve(params) });
}

async function redirectedTo(params: Record<string, string>) {
  try {
    await page(params);
  } catch (error) {
    return (error as Error).message.replace("redirect:", "");
  }
  return null;
}

afterEach(() => vi.resetAllMocks());

describe("/continue with prompt=login (a fresh credential, ADR-0086)", () => {
  it("never issues a code on the live session and offers only Sign in again", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    render(await page({ app: "salesbus", state: STATE, prompt: "login" }));
    expect(
      screen.getByRole("heading", { name: "Sign in again to continue" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: CONTINUE_BUTTON })).toBeNull();
    expect(startHandoff).not.toHaveBeenCalled();
  });

  it("with no account session goes to sign-in and comes back without the prompt", async () => {
    readSessionCookie.mockResolvedValue(null);
    const target = await redirectedTo({
      app: "salesbus",
      state: STATE,
      prompt: "login",
    });
    expect(decodeURIComponent(target ?? "")).toContain(
      `returnTo=/continue?app=salesbus&state=${STATE}`
    );
    expect(target).not.toContain("prompt");
    expect(startHandoff).not.toHaveBeenCalled();
  });

  it("an ordinary sign-in still continues straight in", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({
      kind: "redirect",
      url: "https://salesbus.barrels.gd/?code=c&state=s",
    });
    expect(await redirectedTo({ app: "salesbus", state: STATE })).toBe(
      "https://salesbus.barrels.gd/?code=c&state=s"
    );
  });
});

describe("/continue and a new Terms version (#3419)", () => {
  it("shows the Agree screen first and hands off nothing until it is done", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    agreeDestinationForSession.mockResolvedValue("/agree?returnTo=x");
    expect(await redirectedTo({ app: "bookings", state: STATE })).toBe(
      "/agree?returnTo=x"
    );
    expect(startHandoff).not.toHaveBeenCalled();
    expect(agreeDestinationForSession).toHaveBeenCalledWith(
      "account-session",
      `/continue?app=bookings&state=${STATE}`,
      { namesAccount: true }
    );
  });

  it.each<[string, Record<string, string>, string | null]>([
    ["shows it", {}, "/agree?returnTo=x"],
    ["says so when there is no such screen to show", {}, null],
  ])("when only the hand-off finds it out: %s", async (_, params, answer) => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({ kind: "agree" });
    agreeDestinationForSession.mockResolvedValueOnce(null);
    agreeDestinationForSession.mockResolvedValueOnce(answer);
    const request = { app: "bookings", state: STATE, ...params };
    if (answer) {
      expect(await redirectedTo(request)).toBe(answer);
    } else {
      render(await page(request));
      expect(
        screen.getByRole("heading", {
          name: "This app is not set up for Barrels sign-in yet",
        })
      ).toBeTruthy();
    }
    expect(agreeDestinationForSession.mock.calls).toEqual(
      Array.from({ length: 2 }, () => [
        "account-session",
        `/continue?app=bookings&state=${STATE}`,
        { namesAccount: true },
      ])
    );
  });
});

describe("/continue for the account app (#3419)", () => {
  it("is exempt from the Agree screen, so a person can delete their account or sign out", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    agreeDestinationForSession.mockResolvedValue("/agree?returnTo=x");
    startHandoff.mockResolvedValue({
      kind: "redirect",
      url: "https://account.barrels.gd/cb?code=c",
    });
    expect(await redirectedTo({ app: "account", state: STATE })).toBe(
      "https://account.barrels.gd/cb?code=c"
    );
    expect(agreeDestinationForSession).not.toHaveBeenCalled();
  });
});

describe("/continue for a self-service app (no Join page)", () => {
  const request = { app: "bookings", state: STATE };

  it("goes straight to the app's callback, on any sign-in", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({
      kind: "redirect",
      url: "https://bookings.barrels.gd/auth/callback?code=c&state=s",
    });
    expect(await redirectedTo(request)).toBe(
      "https://bookings.barrels.gd/auth/callback?code=c&state=s"
    );
    // One call, and never the join flag: the app's callback joins.
    expect(startHandoff).toHaveBeenCalledTimes(1);
    expect(startHandoff).toHaveBeenCalledWith(request, "account-session");
  });

  it("never starts a handoff for a malformed state or a signed-out visitor", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    render(await page({ app: "bookings", state: "short" }));
    expect(
      screen.getByRole("heading", { name: "That link didn't work" })
    ).toBeTruthy();

    readSessionCookie.mockResolvedValue(null);
    await redirectedTo(request);
    expect(startHandoff).not.toHaveBeenCalled();
  });

  it("shows what the API answered when the account is refused", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({
      kind: "denied",
      label: "Barrels Bookings",
      detail: "This account can't sign in to this app.",
    });
    render(await page(request));
    expect(
      screen.getByRole("heading", {
        name: "You don't have access to Barrels Bookings",
      })
    ).toBeTruthy();
  });
});

describe("/continue", () => {
  it("sends signed-out visitors to sign in, then back here", async () => {
    readSessionCookie.mockResolvedValue(null);
    expect(await redirectedTo({ app: "events", state: STATE })).toBe(
      `/?app=events&returnTo=${encodeURIComponent(
        `/continue?app=events&state=${STATE}`
      )}`
    );
    expect(startHandoff).not.toHaveBeenCalled();
  });

  it("hands a signed-in account straight back to the app", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({
      kind: "redirect",
      url: "https://events.barrels.gd/auth/callback?code=c&state=s",
    });
    expect(await redirectedTo({ app: "events", state: STATE })).toBe(
      "https://events.barrels.gd/auth/callback?code=c&state=s"
    );
  });

  it("explains that joining a staff app asks an administrator", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({
      kind: "join",
      label: "GMS Admin",
      request: true,
    });
    exchangeSessionForAccessToken.mockResolvedValue({
      user: { email: "ann@example.com", full_name: "Ann", id: "ann" },
    });
    const { container } = render(
      await page({ app: "gaa-admin", state: STATE })
    );
    expect(container.querySelector('input[name="account"]')).toHaveValue("ann");
    expect(container).toHaveTextContent(
      "An administrator approves access to GMS Admin. Join to send your request. You are signed in as Ann."
    );
    expect(screen.getByRole("button", { name: "Join GMS Admin" })).toBeTruthy();
  });

  it("shows a waiting notice once access is requested", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({ kind: "pending", label: "GMS Admin" });
    render(await page({ app: "gaa-admin", state: STATE }));
    expect(
      screen.getByRole("heading", {
        name: "Waiting for approval to use GMS Admin",
      })
    ).toBeTruthy();
  });

  it("tells a person the app is not set up yet, with a way out", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({ kind: "unavailable" });
    render(await page({ app: "gmsdash", state: STATE }));

    expect(
      screen.getByRole("heading", {
        name: "This app is not set up for Barrels sign-in yet",
      })
    ).toBeTruthy();
    expect(screen.getByText(NOT_YOUR_FAULT)).toBeTruthy();
    expect(screen.getByText(SUPPORT_EMAIL)).toBeTruthy();
    expect(screen.getByText(APP_KEY_TEXT)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Go to your account" })
        .getAttribute("href")
    ).toBe("/");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByText(ISNT_AVAILABLE)).toBeNull();
  });

  it.each([
    [
      "the signed-in account",
      { user: { full_name: "", email: "a", id: "ann" } },
      "ann",
    ],
    ["no account when the auth service can't say", null, ""],
  ])("its Sign out names %s", async (_, session, account) => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({ kind: "unavailable" });
    if (session) exchangeSessionForAccessToken.mockResolvedValue(session);
    else exchangeSessionForAccessToken.mockRejectedValue(new Error("down"));
    const { container } = render(await page({ app: "gmsdash", state: STATE }));
    expect(
      container.querySelector<HTMLInputElement>('input[name="account"]')?.value
    ).toBe(account);
    expect(container.querySelector('input[name="session"]')).toHaveValue(
      markOfSession("account-session")
    );
  });

  it("leads to the security page of the account that needs a second step", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockResolvedValue({
      user: { email: "a", full_name: "", id: "ann" },
    });
    startHandoff.mockResolvedValue({ kind: "mfa-enrol" });
    render(await page({ app: "gaa-admin", state: STATE }));
    expect(
      screen
        .getByRole("link", { name: "Open account security" })
        .getAttribute("href")
    ).toBe("/security?for=ann");
  });

  it("keeps the account it has confirmed when a second look-up would fail", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken
      .mockResolvedValueOnce({ user: { email: "a", full_name: "", id: "ann" } })
      .mockRejectedValue(new Error("down"));
    startHandoff.mockResolvedValue({ kind: "mfa-enrol" });
    render(await page({ account: "ann", app: "gaa-admin", state: STATE }));
    expect(
      screen
        .getByRole("link", { name: "Open account security" })
        .getAttribute("href")
    ).toBe("/security?for=ann");
  });

  it("goes through the sign-in also when the auth service can't say who it is", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockRejectedValue(new Error("down"));
    startHandoff.mockResolvedValue({ kind: "mfa-enrol" });
    render(await page({ app: "gaa-admin", state: STATE }));
    expect(
      screen
        .getByRole("link", { name: "Open account security" })
        .getAttribute("href")
    ).toBe("/security?for=null");
  });

  it("explains a missing grant and a broken link", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({
      kind: "denied",
      label: "GMS Admin",
      detail: "No access",
    });
    render(await page({ app: "gaa-admin", state: STATE }));
    expect(
      screen.getByRole("heading", {
        name: "You don't have access to GMS Admin",
      })
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Ask to join" }).getAttribute("href")
    ).toBe("/organisations/join?app=gaa-admin");

    render(await page({ app: "events", state: "short" }));
    expect(
      screen.getByRole("heading", { name: "That link didn't work" })
    ).toBeTruthy();
  });
});

it("offers an explicit fresh challenge while preserving the handoff", async () => {
  readSessionCookie.mockResolvedValue("password-only-session");
  startHandoff.mockResolvedValue({ kind: "mfa-sign-in" });
  exchangeSessionForAccessToken.mockResolvedValue({
    user: { email: "ann@example.com", full_name: "Ann", id: "ann" },
  });
  render(await page({ app: "gaa-admin", state: STATE }));
  const href = screen
    .getByRole("link", { name: "Sign in again" })
    .getAttribute("href");
  const target = new URL(href ?? "", "https://auth.example.com");
  expect(target.searchParams.get("reauth")).toBe("1");
  expect(target.searchParams.get("returnTo")).toBe(
    `/continue?app=gaa-admin&state=${STATE}`
  );
});

it("sends a staff tool or the scanner to a fresh sign-in, then back to the handoff (ADR-0086 f)", async () => {
  readSessionCookie.mockResolvedValue("old-account-session");
  startHandoff.mockResolvedValue({ kind: "reauth" });
  const target = new URL(
    `https://auth.example.com${await redirectedTo({ app: "gaa-admin", state: STATE })}`
  );
  expect(target.searchParams.get("reauth")).toBe("1");
  expect(target.searchParams.get("app")).toBe("gaa-admin");
  expect(target.searchParams.get("returnTo")).toBe(
    `/continue?app=gaa-admin&state=${STATE}`
  );
});

it("offers the passkey second step and returns to the same handoff", async () => {
  readSessionCookie.mockResolvedValue("code-only-session");
  startHandoff.mockResolvedValue({ kind: "mfa-sign-in" });
  exchangeSessionForAccessToken.mockResolvedValue({
    user: { email: "ann@example.com", full_name: "Ann", id: "ann" },
  });
  render(await page({ app: "barrels-admin", state: STATE }));
  const href = screen
    .getByRole("link", { name: "Use your passkey or a recovery code" })
    .getAttribute("href");
  const target = new URL(href ?? "", "https://auth.example.com");
  expect(target.pathname).toBe("/second-step");
  expect(target.searchParams.get("account")).toBe("ann");
  expect(target.searchParams.get("returnTo")).toBe(
    `/continue?app=barrels-admin&state=${STATE}`
  );
});

describe('/continue asks "Continue as" for everyday phone apps (#3755)', () => {
  const CHALLENGE = "c".repeat(43);
  const phone = {
    app: "salesbus",
    state: STATE,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    redirect_uri: "https://salesbus.barrels.gd/",
  };

  it("shows the name and Use another account, and hands nothing over yet", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockResolvedValue({
      user: { full_name: "Ada Lovelace", email: "ada@example.com", id: "ada" },
    });
    const { container } = render(await page(phone));
    // The answer is for this account only.
    expect(container.querySelector('input[name="account"]')).toHaveValue("ada");
    expect(
      screen.getByRole("button", { name: "Continue as Ada Lovelace" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Use another account" })
    ).toBeTruthy();
    expect(startHandoff).not.toHaveBeenCalled();
  });

  it.each(["bus", "carpark", "janitor", "salesbus", "shopkeeper"])(
    "never opens %s as the last account without asking",
    async (app) => {
      readSessionCookie.mockResolvedValue("account-session");
      exchangeSessionForAccessToken.mockResolvedValue({
        user: { full_name: "Ada Lovelace", email: "ada@example.com" },
      });
      render(await page({ ...phone, app }));
      expect(
        screen.getByRole("button", { name: "Use another account" })
      ).toBeTruthy();
      expect(startHandoff).not.toHaveBeenCalled();
    }
  );

  it("falls back to the email when the name is blank", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockResolvedValue({
      user: { full_name: " ", email: "ada@example.com" },
    });
    render(await page(phone));
    expect(
      screen.getByRole("button", { name: "Continue as ada@example.com" })
    ).toBeTruthy();
  });

  function signedInAs(id: string) {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockResolvedValue({
      user: { full_name: id, email: `${id}@example.com`, id },
    });
  }

  it("after the person confirms it runs the hand-off", async () => {
    signedInAs("ann");
    startHandoff.mockResolvedValue({
      kind: "redirect",
      url: "https://salesbus.barrels.gd/?code=c&state=s",
    });
    expect(await redirectedTo({ ...phone, account: "ann" })).toBe(
      "https://salesbus.barrels.gd/?code=c&state=s"
    );
  });

  it.each<Record<string, string>>([{ account: "ann" }, { continue: "1" }])(
    "asks when the answer names another account, or none (%j)",
    async (answer) => {
      signedInAs("ben");
      render(await page({ ...phone, ...answer }));
      expect(
        screen.getByRole("button", { name: "Continue as ben" })
      ).toBeTruthy();
      expect(startHandoff).not.toHaveBeenCalled();
    }
  );

  it("a staff app named for another account asks who is signing in", async () => {
    signedInAs("ben");
    const request = { app: "gaa-admin", state: STATE };
    expect(await redirectedTo({ ...request, account: "ann" })).toBe(
      `/?ask=1&returnTo=${encodeURIComponent(`/continue?app=gaa-admin&state=${STATE}`)}`
    );
    expect(agreeDestinationForSession).not.toHaveBeenCalled();
    expect(startHandoff).not.toHaveBeenCalled();
  });

  it("a staff app named for this account opens", async () => {
    signedInAs("ann");
    startHandoff.mockResolvedValue({
      kind: "redirect",
      url: "https://x.test/",
    });
    expect(
      await redirectedTo({ app: "gaa-admin", state: STATE, account: "ann" })
    ).toBe("https://x.test/");
    // The code is asked for on the very session that was compared.
    expect(exchangeSessionForAccessToken).toHaveBeenCalledWith(
      "account-session"
    );
    expect(startHandoff.mock.calls[0]?.[1]).toBe("account-session");
  });

  it("keeps the confirmation through the Agree screen", async () => {
    signedInAs("ann");
    agreeDestinationForSession.mockResolvedValue("/agree?returnTo=x");
    await redirectedTo({ ...phone, account: "ann" });
    expect(agreeDestinationForSession).toHaveBeenCalledWith(
      "account-session",
      `/continue?app=salesbus&state=${STATE}&account=ann`,
      { namesAccount: false }
    );
  });

  it("names nobody on the Agree screen while the question is still open", async () => {
    signedInAs("ann");
    agreeDestinationForSession.mockResolvedValue("/agree?returnTo=x");
    await redirectedTo(phone);
    expect(agreeDestinationForSession).toHaveBeenCalledWith(
      "account-session",
      `/continue?app=salesbus&state=${STATE}`,
      { namesAccount: false }
    );
  });

  it("never asks on prompt=login: that screen stays the only one", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockResolvedValue({
      user: { email: "ann@example.com", full_name: "Ann", id: "ann" },
    });
    const { container } = render(await page({ ...phone, prompt: "login" }));
    expect(
      screen.getByRole("heading", { name: "Sign in again to continue" })
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: CONTINUE_BUTTON })).toBeNull();
    expect(startHandoff).not.toHaveBeenCalled();
    // The button may end the session of this account only.
    expect(
      container.querySelector<HTMLInputElement>("input[name=account]")?.value
    ).toBe("ann");
  });

  it("leaves the scanner and unlisted apps on their own rules", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({
      kind: "redirect",
      url: "https://scan.barrels.gd/organiser?code=c&state=s",
    });
    expect(
      await redirectedTo({
        ...phone,
        app: "ticketing",
        redirect_uri: "https://scan.barrels.gd/organiser",
      })
    ).toBe("https://scan.barrels.gd/organiser?code=c&state=s");
    expect(exchangeSessionForAccessToken).not.toHaveBeenCalled();
  });

  it("an app that sends no PKCE challenge is not asked", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    startHandoff.mockResolvedValue({
      kind: "redirect",
      url: "https://x.test/",
    });
    await redirectedTo({ app: "salesbus", state: STATE });
    expect(exchangeSessionForAccessToken).not.toHaveBeenCalled();
  });

  it.each([
    ["no session", () => readSessionCookie.mockResolvedValue(null)],
    [
      "an ended session",
      () => {
        readSessionCookie.mockResolvedValue("ended");
        exchangeSessionForAccessToken.mockRejectedValue({ status: 401 });
      },
    ],
    [
      "a cookie that is no session",
      () => {
        readSessionCookie.mockResolvedValue("short");
        exchangeSessionForAccessToken.mockRejectedValue({ status: 422 });
      },
    ],
  ])(
    "keeps who was expected back on the way to sign-in: %s",
    async (_name, arrange) => {
      arrange();
      const target = await redirectedTo({
        account: "ann",
        app: "account",
        state: STATE,
      });
      const query = new URL(target ?? "", "https://auth.test").searchParams;
      // The sign-in page asks who it is when anybody but this account is signed in.
      expect(query.get("account")).toBe("ann");
      expect(query.get("returnTo")).toBe(
        `/continue?app=account&state=${STATE}`
      );
    }
  );

  it("sends a dead session to sign-in", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockRejectedValue({ status: 401 });
    expect(await redirectedTo(phone)).toContain("/?app=salesbus");
  });

  it("does not treat an outage as a dead session", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockRejectedValue({ status: 503 });
    await expect(page(phone)).rejects.toEqual({ status: 503 });
  });
});
