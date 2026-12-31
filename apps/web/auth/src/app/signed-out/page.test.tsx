// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookie = vi.hoisted(() => vi.fn());
const exchangeSessionForAccessToken = vi.hoisted(() => vi.fn());
class FakeAuthApiError extends Error {
  code: string | undefined;
  status: number;
  constructor(status: number, code?: string) {
    super("api");
    this.code = code;
    this.status = status;
  }
}
vi.mock("next/cache", () => ({ unstable_noStore: () => undefined }));
vi.mock("@/lib/session", () => ({
  exchangeSessionForAccessToken,
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
  readSessionCookie,
}));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
const fetchAppLabel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/handoff", () => ({ fetchAppLabel }));
vi.mock("@/app/actions", () => ({
  signOutAction: vi.fn(),
  signOutThisDeviceAction: vi.fn(),
}));
vi.mock("@/lib/app-links", () => ({
  getAppHrefs: () => ({
    admin: "https://admin.example.test",
    "barrels-admin": "https://console.example.test",
    events: "https://events.example.test",
  }),
}));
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
import SignedOutPage from "./page";

async function show(params: Record<string, string>) {
  render(await SignedOutPage({ searchParams: Promise.resolve(params) }));
}

afterEach(() => vi.clearAllMocks());
beforeEach(() => {
  exchangeSessionForAccessToken.mockResolvedValue({
    user: { email: "ann@example.com", full_name: "Ann Lee", id: "ann" },
  });
});

/** Every sign-out form counts only for the session that is here now. */
function expectFormsBound() {
  const forms = [...document.querySelectorAll("form")];
  expect(forms.length).toBeGreaterThan(0);
  for (const form of forms) {
    expect(form.querySelector('input[name="session"]')).toHaveValue(
      markOfSession("account-session")
    );
  }
}

function formAccount(button: string) {
  return screen
    .getByRole("button", { name: button })
    .closest("form")
    ?.querySelector<HTMLInputElement>('input[name="account"]')?.value;
}

const NOTHING_SIGNED_IN = /Nothing on this device/u;
// A claim that every app is closed.
const ALL_APPS = /all apps|every app\b/u;
const NOT_ENDED = /ended your Barrels sessions/u;
const MAY_STILL_BE_SIGNED_IN = /may still be signed in/u;
const CHOOSE_SIGN_OUT_ALL = /choose Sign out everywhere under Your devices/u;
const MAY_STILL_SHOW = /may still show your name/u;
const APPS_HERE_ENDED = /ended your Barrels sign-in here and the apps/u;
const CHECK_THE_APPS = /sign out there if your name stays/u;
const NOT_CONFIRMED = /could not confirm that the apps/u;
const OTHER_DEVICES = /Your other devices are still signed in/u;
const EVERYWHERE = /ended your Barrels sessions everywhere/u;
const MAY_BE_SIGNED_IN_HERE =
  /could not check whether this browser is still signed in to Barrels/u;
const ENDED_BUT_MAY_BE_SIGNED_IN =
  /ended the Barrels sessions of the account you signed out of.*could not check whether this browser/u;
const LEFT_AND_ANN_STAYS =
  /account you signed out of.*still signed in as Ann Lee, and that sign-in was not ended/u;
const OPENS_AS_ANN =
  /still signed in to Barrels as Ann Lee, so opening GMS Admin again signs in as Ann Lee/u;
const FOR_ANN = /could not sign this browser out of Barrels for Ann Lee\./u;
const YOU_ARE_STILL = /You're still signed in/u;
const AS_ANN = /signed in (?:to Barrels )?as Ann Lee/u;
const SIGNED_OUT_OF = /^You signed out of /u;

describe("the sign-out forms", () => {
  it.each<[string, Record<string, string>, number | null]>([
    ["after an app's sign-out", { app: "bookings" }, null],
    ["on a phone", { app: "bookings", device: "1" }, null],
    ["in an outage", { app: "bookings" }, 503],
    ["after a failed sign-out", { done: "not-ended" }, null],
    ["after a failed sign-out, in an outage", { done: "not-ended" }, 503],
    [
      "after a failed Sign out everywhere, in an outage",
      { account: "ann", done: "not-ended", try: "all" },
      503,
    ],
  ])("count for the session that is here now %s", async (_, query, status) => {
    readSessionCookie.mockResolvedValue("account-session");
    if (status) {
      exchangeSessionForAccessToken.mockRejectedValue(
        new FakeAuthApiError(status)
      );
    }
    await show(query);
    expectFormsBound();
  });
});

describe("a sign-out that nobody confirmed (done=not-ended)", () => {
  it("says so, names the account and offers it again for that account", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "bookings", done: "not-ended" });
    expect(screen.getByRole("heading")).toHaveTextContent(
      "You may still be signed in"
    );
    expect(screen.getByText(FOR_ANN)).toBeVisible();
    expect(formAccount("Try again")).toBe("ann");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it.each([["ann"], ["unknown"], ["locked"]])(
    "offers Sign out everywhere again for the account that asked (%s)",
    async (who) => {
      readSessionCookie.mockResolvedValue("account-session");
      if (who !== "ann") {
        exchangeSessionForAccessToken.mockRejectedValue(
          new FakeAuthApiError(who === "locked" ? 401 : 503)
        );
      }
      await show({ account: "ann", done: "not-ended", try: "all" });
      expect(formAccount("Try again")).toBe("ann");
      expect(
        screen
          .getByRole("button", { name: "Try again" })
          .closest("form")
          ?.querySelector<HTMLInputElement>('input[name="returnTo"]')?.value
      ).toBe("/signed-out?all=1");
      expect(formAccount("Sign out on this device only")).toBe("ann");
    }
  );

  it.each([["ben"], ["<b>ann</b>"], [""]])(
    "offers only this device when the address names %j and Ann is signed in",
    async (asked) => {
      readSessionCookie.mockResolvedValue("account-session");
      await show({ account: asked, done: "not-ended", try: "all" });
      expect(formAccount("Try again")).toBe("ann");
      expect(screen.getAllByRole("button")).toHaveLength(1);
    }
  );

  it("offers it again for a locked sign-in whose cookie is still here", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockRejectedValue(new FakeAuthApiError(401));
    await show({ done: "not-ended" });
    expect(formAccount("Try again")).toBeUndefined();
    expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
  });

  it("offers it again without a name when nobody can say who is signed in", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockRejectedValue(new FakeAuthApiError(503));
    await show({ done: "not-ended" });
    expect(formAccount("Try again")).toBeUndefined();
  });

  it("without an account sign-in here, says that the apps are not confirmed", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ done: "not-ended" });
    expect(screen.getByText(NOT_CONFIRMED)).toBeVisible();
  });
});

describe("/signed-out", () => {
  it("says which app was left and offers to sign out everywhere", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "gaa-admin" });
    expect(
      screen.getByRole("heading", { name: "You signed out of GMS Admin" })
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Sign in to GMS Admin again" })
    ).toHaveProperty("href", "https://admin.example.test/");
    expect(
      screen.getByRole("button", { name: "Sign out everywhere" })
    ).toBeTruthy();
    expect(
      document.querySelector<HTMLInputElement>('input[name="returnTo"]')?.value
    ).toBe("/signed-out?all=1");
  });

  it("names the Barrels staff console and links back to it", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "barrels-admin" });
    expect(
      screen.getByRole("link", { name: "Sign in to Barrels admin again" })
    ).toHaveProperty("href", "https://console.example.test/");
  });

  it("does not link to an app it does not know", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "https://evil.example" });
    expect(
      screen.getByRole("heading", { name: "You signed out of this app" })
    ).toBeTruthy();
    expect(screen.queryByText("Sign in to this app again")).toBeNull();
    expect(document.querySelector('a[href*="evil"]')).toBeNull();
  });

  it("confirms a full sign-out without promising every app is closed", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ all: "1", app: "events" });
    expect(
      screen.getByRole("heading", {
        name: "You're signed out of your Barrels account",
      })
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: ALL_APPS })).toBeNull();
    expect(screen.queryByText(NOTHING_SIGNED_IN)).toBeNull();
    expect(screen.getByText(MAY_STILL_SHOW)).toBeTruthy();
    expect(screen.getByText(EVERYWHERE)).toBeTruthy();
    expect(screen.queryByText(APPS_HERE_ENDED)).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the account that left apart from the one still signed in", async () => {
    // An app ended every session of one person; another is signed in here.
    readSessionCookie.mockResolvedValue("account-session");
    await show({ all: "1", app: "hr" });
    expect(
      screen.getByRole("heading", { name: "You're signed out" })
    ).toBeTruthy();
    expect(screen.getByText(LEFT_AND_ANN_STAYS)).toBeTruthy();
    expect(screen.queryByText(YOU_ARE_STILL)).toBeNull();
    // Whoever left gets no button that ends the other person's sessions.
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Choose an account" })
        .getAttribute("href")
    ).toBe("/?ask=1");
  });

  it("names who an app opens as after its own sign-out", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "gaa-admin" });
    expect(screen.getByText(OPENS_AS_ANN)).toBeTruthy();
    expect(screen.queryByText(YOU_ARE_STILL)).toBeNull();
  });

  it("does not say everything is signed out when all=1 but the account session is live", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ all: "1", app: "account" });
    expect(screen.queryByRole("heading", { name: ALL_APPS })).toBeNull();
    expect(screen.queryByText(NOTHING_SIGNED_IN)).toBeNull();
    expect(screen.queryByText(EVERYWHERE)).toBeNull();
  });

  it("does not say all apps when one app was left and the account session is gone", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ app: "events" });
    expect(screen.queryByText(ALL_APPS)).toBeNull();
    expect(screen.getByRole("heading", { name: SIGNED_OUT_OF })).toBeTruthy();
  });

  it("says only 'signed out' when no app is named and nothing is signed in", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({});
    expect(
      screen.getByRole("heading", { name: "You're signed out" })
    ).toBeTruthy();
    // The landing after an all-apps sign-out that did not reach the API.
    expect(screen.queryByText(NOT_ENDED)).toBeNull();
    expect(screen.getByText(MAY_STILL_BE_SIGNED_IN)).toBeTruthy();
    expect(screen.getByText(CHOOSE_SIGN_OUT_ALL)).toBeTruthy();
  });

  it("sizes every button and link to at least 44 px", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "gaa-admin" });
    const controls = [
      ...document.querySelectorAll("a, button"),
    ] as HTMLElement[];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      expect(control.className).toContain("min-h-13");
    }
  });

  it.each([401, 403, 422])(
    "does not claim you are still signed in when the session answers %i",
    async (status) => {
      readSessionCookie.mockResolvedValue("revoked-session");
      exchangeSessionForAccessToken.mockImplementation(() => {
        throw new FakeAuthApiError(status);
      });
      await show({ app: "gaa-admin" });
      expect(screen.queryByText(ALL_APPS)).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    }
  );

  it.each([
    ["the API answers 503", new FakeAuthApiError(503)],
    ["the API does not answer", new TypeError("fetch failed")],
  ])(
    "says that Barrels may still be signed in here when %s",
    async (_, failure) => {
      readSessionCookie.mockResolvedValue("account-session");
      exchangeSessionForAccessToken.mockRejectedValue(failure);
      await show({ app: "gaa-admin" });
      expect(
        screen.getByRole("heading", { name: "You signed out of GMS Admin" })
      ).toBeTruthy();
      expect(screen.getByText(MAY_BE_SIGNED_IN_HERE)).toBeTruthy();
      // Nobody is known, so the form names nobody: this browser's session only.
      const button = "Sign out of Barrels on this browser";
      expect(formAccount(button)).toBeUndefined();
      expect(
        document.querySelector<HTMLInputElement>('input[name="returnTo"]')
          ?.value
      ).toBe("/signed-out");
      expect(reportError).toHaveBeenCalledWith(failure, "auth-session");
    }
  );

  it("never calls a locked sign-in signed out", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockRejectedValue(
      new FakeAuthApiError(401, "session_idle")
    );
    await show({ app: "account" });
    expect(screen.getByText(MAY_BE_SIGNED_IN_HERE)).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Sign out of Barrels on this browser",
      })
    ).toBeTruthy();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("still says what ended when it can't check this browser", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    exchangeSessionForAccessToken.mockRejectedValue(new FakeAuthApiError(503));
    await show({ all: "1", app: "gaa-admin" });
    expect(
      screen.getByRole("heading", { name: "You're signed out" })
    ).toBeTruthy();
    expect(screen.getByText(ENDED_BUT_MAY_BE_SIGNED_IN)).toBeTruthy();
  });
});

describe("the account that a sign-out button is for", () => {
  it.each([
    ["Sign out everywhere", { app: "gaa-admin" }],
    ["Sign out of Barrels on this phone", { app: "salesbus", device: "1" }],
  ])("%s names the signed-in account", async (button, params) => {
    readSessionCookie.mockResolvedValue("account-session");
    fetchAppLabel.mockResolvedValue("Salesbus");
    await show(params as Record<string, string>);
    expect(formAccount(button)).toBe("ann");
    expect(screen.getByText(AS_ANN)).toBeTruthy();
  });
});

describe("the this-device landing (done=phone)", () => {
  it("says what ended and what did not, and never claims everywhere", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ done: "phone" });
    expect(
      screen.getByRole("heading", {
        name: "You're signed out on this device",
      })
    ).toBeTruthy();
    expect(screen.getByText(APPS_HERE_ENDED)).toBeTruthy();
    expect(screen.getByText(OTHER_DEVICES)).toBeTruthy();
    // An app from before the browser was remembered can stay: the person checks.
    expect(screen.getByText(CHECK_THE_APPS)).toBeTruthy();
    expect(screen.queryByText(EVERYWHERE)).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
  });

  it("claims only the cleared sign-in when the end was not confirmed", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ done: "not-ended" });
    expect(
      screen.getByRole("heading", {
        name: "Your sign-in was cleared on this device",
      })
    ).toBeTruthy();
    expect(screen.getByText(NOT_CONFIRMED)).toBeTruthy();
    expect(screen.queryByText(APPS_HERE_ENDED)).toBeNull();
    expect(screen.queryByText(EVERYWHERE)).toBeNull();
  });

  it("ignores any other value of done", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ done: "<b>hi</b>" });
    expect(screen.queryByText(APPS_HERE_ENDED)).toBeNull();
    expect(screen.queryByText(EVERYWHERE)).toBeNull();
    expect(screen.queryByText("hi")).toBeNull();
  });

  it("does not use the this-device copy when all=1 is also present", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ all: "1", done: "phone" });
    expect(screen.getByText(EVERYWHERE)).toBeTruthy();
    expect(screen.queryByText(APPS_HERE_ENDED)).toBeNull();
  });

  it("the this-phone button posts no return target of its own", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "salesbus", device: "1" });
    expect(document.querySelector('input[name="returnTo"]')).toBeNull();
  });
});

describe("a phone app's Sign out (device=1, ADR-0086)", () => {
  it("offers to sign out of Barrels on this phone, in plain words", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    fetchAppLabel.mockResolvedValue("Salesbus");
    await show({ app: "salesbus", device: "1" });
    expect(
      screen.getByRole("heading", { name: "You signed out of Salesbus" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Sign out of Barrels on this phone" })
    ).toBeTruthy();
    expect(screen.queryByText("Sign in to Salesbus again")).toBeNull();
    expect(fetchAppLabel).toHaveBeenCalledWith("salesbus", 1500);
  });

  it("does not claim all apps when the account session is already gone", async () => {
    readSessionCookie.mockResolvedValue(null);
    await show({ app: "salesbus", device: "1" });
    expect(screen.queryByText(ALL_APPS)).toBeNull();
    expect(fetchAppLabel).not.toHaveBeenCalled();
  });

  it("never looks up an app key that is not registry-shaped", async () => {
    readSessionCookie.mockResolvedValue("account-session");
    await show({ app: "../x", device: "1" });
    expect(fetchAppLabel).not.toHaveBeenCalled();
  });
});
