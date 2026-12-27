// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => vi.fn().mockResolvedValue("password-session"));
const exchange = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  readSessionCookie: session,
  exchangeSessionForAccessToken: exchange,
  isAuthApiError: vi.fn(),
}));
vi.mock("next/cache", () => ({ unstable_noStore: vi.fn() }));
const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  })
);
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/components/password-sign-in", () => ({
  PasswordSignIn: ({
    appName,
    askWhenSignedIn,
    codeHref,
    returnTo,
  }: {
    appName: string | null;
    askWhenSignedIn?: boolean;
    codeHref: string | null;
    returnTo: string | null;
  }) => (
    <div
      data-app-name={appName ?? ""}
      data-ask={String(askWhenSignedIn ?? false)}
      data-code-href={codeHref ?? ""}
      data-testid="fresh-sign-in"
    >
      {returnTo}
    </div>
  ),
}));
vi.mock("@/components/EmailCodeForm", () => ({
  EmailCodeForm: ({
    after,
    askWhenSignedIn,
    identity,
    intro,
    newsletter = true,
    options,
    passwordHref,
    returnTo,
  }: {
    after?: React.ReactNode;
    askWhenSignedIn?: boolean;
    identity?: React.ReactNode;
    intro?: React.ReactNode;
    newsletter?: boolean;
    options?: React.ReactNode;
    passwordHref?: string;
    returnTo: string | null;
  }) => (
    <>
      {identity}
      {intro}
      <div
        data-ask={String(askWhenSignedIn ?? false)}
        data-newsletter={String(newsletter)}
        data-password-href={passwordHref ?? ""}
        data-testid="code-first-sign-in"
      >
        {returnTo}
      </div>
      {options}
      {after}
    </>
  ),
}));
vi.mock("@/app/who-is-signing-in/actions", () => ({
  continueAsSignedIn: vi.fn(),
  signInAsAnotherPerson: vi.fn(),
}));
const directoryName = vi.hoisted(() =>
  vi.fn(() => "GMS Admin" as string | null)
);
const fetchAppLabel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/handoff", () => ({
  APP_LABEL_TIMEOUT_MS: 1500,
  fetchAppLabel,
  handoffRequestFromReturnTo: (returnTo: string | null) => {
    if (!returnTo?.startsWith("/continue?")) return null;
    const query = new URLSearchParams(returnTo.slice("/continue?".length));
    const app = query.get("app");
    const state = query.get("state") ?? "";
    const codeChallenge = query.get("code_challenge") ?? undefined;
    return app && state.length >= 16 ? { app, codeChallenge, state } : null;
  },
}));
vi.mock("@/components/app-directory", () => ({
  getAppDisplayName: directoryName,
}));
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
  AuthHeading: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@/components/passkey-sign-in", () => ({ PasskeySignIn: () => null }));
const accountUrl = vi.hoisted(() =>
  vi.fn((path: string): string | null => `https://account.barrels.gd${path}`)
);
vi.mock("@/lib/app-links", () => ({
  getAppHrefs: () => ({ weather: "https://weather.example.test" }),
}));
vi.mock("@/lib/account-links", () => ({
  accountPageUrlFor: (account: string, path: string) => {
    const url = accountUrl(path);
    return url && `${url}?for=${account}`;
  },
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const agreeDestination = vi.hoisted(() =>
  vi.fn((): Promise<string | null> => Promise.resolve(null))
);
vi.mock("@/lib/terms-api", () => ({ agreeDestination }));

import Home, { generateMetadata } from "./page";

const FOR_BARRELS_ACCOUNT = /for Barrels account/u;

const BARRELS_BOOKINGS = /Barrels Bookings/u;
const AGREEMENT = /By continuing, you agree to the/u;
const PUBLIC_WARNINGS = "Read warnings without signing in";

it("shows a fresh sign-in despite an existing session when MFA reauthentication is requested", async () => {
  const returnTo = "/continue?app=gaa-admin&state=verified-handoff-state";
  render(
    await Home({
      searchParams: Promise.resolve({
        app: "gaa-admin",
        returnTo,
        reauth: "1",
      }),
    })
  );
  expect(session).not.toHaveBeenCalled();
  // The same order as every other sign-in: the emailed code, not the password.
  expect(screen.getByTestId("code-first-sign-in")).toHaveTextContent(returnTo);
  expect(screen.getByTestId("code-first-sign-in")).toHaveAttribute(
    "data-newsletter",
    "false"
  );
  expect(screen.queryByTestId("fresh-sign-in")).toBeNull();
  expect(
    screen.getByRole("heading", { name: "Sign in to GMS Admin" })
  ).toBeInTheDocument();
});

it.each(["code", "password"])(
  "links to public warnings on the GMS Pro %s screen",
  async (method) => {
    session.mockResolvedValueOnce(null);
    render(
      await Home({
        searchParams: Promise.resolve({
          method,
          returnTo: `/continue?app=gmsdash&state=${"s".repeat(32)}`,
        }),
      })
    );
    expect(screen.getByRole("link", { name: PUBLIC_WARNINGS })).toHaveAttribute(
      "href",
      "https://weather.example.test/alerts"
    );
  }
);

it("is one screen for a new and a returning person: email, Google, more ways", async () => {
  render(
    await Home({
      searchParams: Promise.resolve({
        app: "gaa-admin",
        returnTo: "/dashboard",
      }),
    })
  );
  expect(screen.queryByTestId("fresh-sign-in")).toBeNull();
  expect(
    screen.getByRole("heading", {
      name: "Sign in or create an account for GMS Admin",
    })
  ).toBeInTheDocument();
  expect(screen.getByTestId("code-first-sign-in")).toHaveTextContent(
    "/dashboard"
  );
  expect(
    screen.getByRole("link", { name: "Continue with Google" })
  ).toBeInTheDocument();
  // No separate sign-up path: the same code creates the account.
  expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
});

it("keeps the password route behind 'More ways to sign in', after the code and Google", async () => {
  render(
    await Home({
      searchParams: Promise.resolve({
        app: "gaa-admin",
        returnTo: "/dashboard",
      }),
    })
  );
  const more = screen.getByText("More ways to sign in");
  expect(more.tagName).toBe("SUMMARY");
  expect(more.closest("details")).not.toHaveAttribute("open");
  const password = screen.getByRole("link", {
    hidden: true,
    name: "Sign in with a password",
  });
  expect(password).toHaveAttribute(
    "href",
    "/?app=gaa-admin&method=password&ask=1&returnTo=%2Fdashboard"
  );
  const google = screen.getByRole("link", {
    name: "Continue with Google",
  });
  const controls = Array.from(document.querySelectorAll("a, summary"));
  expect(controls.indexOf(google)).toBeLessThan(controls.indexOf(more));
});

it("names the app once: the icon block names it, so the heading does not", async () => {
  directoryName.mockReturnValueOnce("Bookings");
  render(
    await Home({
      searchParams: Promise.resolve({ app: "bookings", returnTo: "/studio" }),
    })
  );
  expect(screen.getByTestId("app-identity")).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: "Sign in or create an account" })
  ).toBeInTheDocument();
  expect(screen.queryByText(BARRELS_BOOKINGS)).toBeNull();
});

it("has a plain heading when no app is named", async () => {
  directoryName.mockReturnValueOnce(null);
  render(await Home({ searchParams: Promise.resolve({}) }));
  expect(
    screen.getByRole("heading", { name: "Sign in or create an account" })
  ).toBeInTheDocument();
  expect(fetchAppLabel).not.toHaveBeenCalled();
});

it("names the app a handoff is for, from the registry and not from ?app=", async () => {
  directoryName.mockReturnValueOnce(null);
  fetchAppLabel.mockResolvedValueOnce("Barrels Bookings");
  render(
    await Home({
      searchParams: Promise.resolve({
        app: "gaa-admin",
        returnTo: `/continue?app=bookings&state=${"s".repeat(32)}`,
      }),
    })
  );
  expect(directoryName).toHaveBeenLastCalledWith("bookings");
  expect(fetchAppLabel).toHaveBeenCalledWith("bookings", 1500);
  // The icon block names the app, so the heading does not repeat it.
  expect(screen.getByTestId("app-identity")).toHaveTextContent("Bookings");
  expect(
    screen.getByRole("heading", { name: "Sign in or create an account" })
  ).toBeInTheDocument();
});

it("says 'a Barrels account' when the handoff is for the account itself", async () => {
  directoryName.mockReturnValueOnce(null);
  fetchAppLabel.mockResolvedValueOnce("Barrels account");
  render(
    await Home({
      searchParams: Promise.resolve({
        app: "gaa-admin",
        returnTo: `/continue?app=account&state=${"s".repeat(32)}`,
      }),
    })
  );
  expect(
    screen.getByRole("heading", { name: "Sign in or create a Barrels account" })
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: FOR_BARRELS_ACCOUNT })
  ).toBeNull();
});

it("offers the emailed-code option on a reauthentication step (#3080)", async () => {
  const returnTo = "/continue?app=gaa-admin&state=s";
  render(
    await Home({
      searchParams: Promise.resolve({
        method: "password",
        reauth: "1",
        returnTo,
      }),
    })
  );
  const href = screen
    .getByTestId("fresh-sign-in")
    .getAttribute("data-code-href");
  const link = new URL(href ?? "", "https://auth.test");
  expect(link.pathname).toBe("/");
  expect(link.searchParams.get("reauth")).toBe("1");
  expect(link.searchParams.get("method")).toBeNull();
  expect(link.searchParams.get("returnTo")).toBe(returnTo);
});

it("shows the code form on a reauthentication step first, and keeps the way back to the password", async () => {
  const returnTo = "/continue?app=gaa-admin&state=s";
  render(
    await Home({
      searchParams: Promise.resolve({ reauth: "1", returnTo }),
    })
  );
  expect(session).not.toHaveBeenCalled();
  expect(screen.getByTestId("code-first-sign-in")).toHaveTextContent(returnTo);
  const back = screen.getByRole("link", {
    hidden: true,
    name: "Sign in with a password",
  });
  // The code step offers the same address.
  expect(screen.getByTestId("code-first-sign-in")).toHaveAttribute(
    "data-password-href",
    back.getAttribute("href")
  );
  const link = new URL(back.getAttribute("href") ?? "", "https://auth.test");
  expect(link.searchParams.get("reauth")).toBe("1");
  expect(link.searchParams.get("method")).toBe("password");
  expect(link.searchParams.get("returnTo")).toBe(returnTo);
});

it("offers the emailed-code link on a plain password request", async () => {
  render(
    await Home({
      searchParams: Promise.resolve({
        method: "password",
        returnTo: "/dashboard",
      }),
    })
  );
  expect(screen.getByTestId("fresh-sign-in")).toHaveAttribute(
    "data-code-href",
    "/?ask=1&returnTo=%2Fdashboard"
  );
});

it("keeps the password form when the password method is asked for", async () => {
  render(
    await Home({
      searchParams: Promise.resolve({
        method: "password",
        returnTo: "/dashboard",
      }),
    })
  );
  expect(screen.queryByTestId("code-first-sign-in")).toBeNull();
  expect(screen.getByTestId("fresh-sign-in")).toHaveTextContent("/dashboard");
});

it("tells the person their email changed, from a fixed notice code only", async () => {
  render(
    await Home({
      searchParams: Promise.resolve({ notice: "email-changed" }),
    })
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "Your email address has changed. Sign in with the new address."
  );
});

it("shows nothing for an unknown notice code and never echoes it", async () => {
  render(
    await Home({
      searchParams: Promise.resolve({ notice: "<script>alert(1)</script>" }),
    })
  );
  expect(screen.queryByRole("status")).toBeNull();
  expect(document.body.textContent).not.toContain("alert(1)");
});

it("falls back to the plain heading when the registry is slow or down", async () => {
  directoryName.mockReturnValueOnce(null);
  // fetchAppLabel answers null on a timeout or an error (lib/handoff.test.ts).
  fetchAppLabel.mockResolvedValueOnce(null);
  render(
    await Home({
      searchParams: Promise.resolve({
        returnTo: `/continue?app=bookings&state=${"s".repeat(32)}`,
      }),
    })
  );
  expect(
    screen.getByRole("heading", { name: "Sign in or create an account" })
  ).toBeInTheDocument();
  expect(screen.getByTestId("code-first-sign-in")).toBeInTheDocument();
});

it.each([
  ["password", { method: "password" }],
  ["reauthentication password", { method: "password", reauth: "1" }],
])(
  "names the app from returnTo, not ?app=, on the %s screen too",
  async (_name, mode) => {
    render(
      await Home({
        searchParams: Promise.resolve({
          ...mode,
          app: "events",
          returnTo: `/continue?app=gaa-admin&state=${"s".repeat(32)}`,
        }),
      })
    );
    expect(directoryName).toHaveBeenLastCalledWith("gaa-admin");
    expect(screen.getByTestId("fresh-sign-in")).toHaveAttribute(
      "data-app-name",
      "gaa-admin"
    );
    expect(
      screen.getByRole("heading", { name: "Sign in to GMS Admin" })
    ).toBeInTheDocument();
    // These screens use the sign-in page's own names only, never the registry.
    expect(fetchAppLabel).not.toHaveBeenCalled();
  }
);

describe("sign-in page title", () => {
  it("is 'Sign in to <app>' for a signed-out visitor, the same wording as the heading", async () => {
    session.mockResolvedValueOnce(null);
    await expect(
      generateMetadata({
        searchParams: Promise.resolve({ app: "gaa-admin" }),
      })
    ).resolves.toEqual({ title: "Sign in to GMS Admin" });
  });

  it("is 'Your account' when a session cookie is present, but sign-in on reauthentication", async () => {
    session.mockResolvedValueOnce("password-session");
    await expect(
      generateMetadata({ searchParams: Promise.resolve({}) })
    ).resolves.toEqual({ title: "Your account" });
    session.mockResolvedValueOnce("password-session");
    await expect(
      generateMetadata({ searchParams: Promise.resolve({ reauth: "1" }) })
    ).resolves.toEqual({ title: "Sign in to GMS Admin" });
  });
});

describe("signed-in visitors", () => {
  const user = {
    email: "p@example.com",
    full_name: "P Person",
    id: "00000000-0000-0000-0000-000000000001",
    is_active: true,
    is_superuser: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    session.mockResolvedValue("password-session");
    exchange.mockResolvedValue({ access_token: "token", user });
    accountUrl.mockImplementation(
      (path: string): string | null => `https://account.barrels.gd${path}`
    );
  });

  async function attempt(params: Record<string, string>): Promise<string> {
    try {
      await Home({ searchParams: Promise.resolve(params) });
    } catch (error) {
      return (error as Error).message;
    }
    return "rendered";
  }

  it("are sent to the account home, not shown a profile here", async () => {
    expect(await attempt({})).toBe(
      `REDIRECT:https://account.barrels.gd/?for=${user.id}`
    );
  });

  it("still go to the return target when one is given", async () => {
    const returnTo = "/continue?app=gaa-admin&state=verified-handoff-state";
    expect(await attempt({ returnTo })).toBe(
      `REDIRECT:${returnTo}&account=${user.id}`
    );
  });

  it("see the sign-in form on a MFA reauthentication step", async () => {
    expect(await attempt({ reauth: "1" })).toBe("rendered");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("are asked who is signing in when this step was for another account", async () => {
    render(
      await Home({
        searchParams: Promise.resolve({
          account: "another-account",
          returnTo: "/continue?app=gmsdash&state=verified-handoff-state",
        }),
      })
    );
    expect(
      screen.getByRole("button", { name: "Continue as P Person" })
    ).toBeInTheDocument();
  });

  it("are sent on with their id when this step was for them", async () => {
    await expect(
      Home({
        searchParams: Promise.resolve({
          account: user.id,
          returnTo: "/continue?app=gmsdash&state=verified-handoff-state",
        }),
      })
    ).rejects.toThrow(
      `/continue?app=gmsdash&state=verified-handoff-state&account=${user.id}`
    );
  });

  it("are asked who is signing in, and not sent on, when the page is told to ask", async () => {
    const returnTo = "/continue?app=gmsdash&state=verified-handoff-state";
    const { container } = render(
      await Home({ searchParams: Promise.resolve({ ask: "1", returnTo }) })
    );
    expect(
      screen.getByRole("button", { name: "Continue as P Person" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Use another account" })
    ).toBeInTheDocument();
    expect(container.querySelector('input[name="account"]')).toHaveValue(
      user.id
    );
    for (const input of container.querySelectorAll('input[name="returnTo"]')) {
      expect(input).toHaveValue(returnTo);
    }
    expect(redirect).not.toHaveBeenCalled();
    // Agreeing is a decision of the person who is signed in: ask who it is first.
    expect(agreeDestination).not.toHaveBeenCalled();
  });

  it("get the form, not the question, when nobody is signed in any more", async () => {
    session.mockResolvedValue(null);
    render(await Home({ searchParams: Promise.resolve({ ask: "1" }) }));
    expect(screen.getByTestId("code-first-sign-in")).toBeInTheDocument();
  });

  it.each(["code", "password"])(
    "have the %s form ask only where the page would send them on",
    async (method) => {
      const id = method === "code" ? "code-first-sign-in" : "fresh-sign-in";
      session.mockResolvedValue(null);
      const first = render(
        await Home({ searchParams: Promise.resolve({ method }) })
      );
      expect(screen.getByTestId(id)).toHaveAttribute("data-ask", "true");
      first.unmount();
      // A second sign-in keeps its form while the session exists.
      render(
        await Home({ searchParams: Promise.resolve({ method, reauth: "1" }) })
      );
      expect(screen.getByTestId(id)).toHaveAttribute("data-ask", "false");
    }
  );

  it("see the sign-in form when no account host is known or account sign-in is off", async () => {
    accountUrl.mockReturnValue(null);
    render(await Home({ searchParams: Promise.resolve({}) }));
    // This form stays, so asking here would come back to itself.
    expect(screen.getByTestId("code-first-sign-in")).toHaveAttribute(
      "data-ask",
      "false"
    );
  });

  it("see the sign-in form when the saved session is refused", async () => {
    exchange.mockRejectedValueOnce(new Error("refused"));
    expect(await attempt({})).toBe("rendered");
    expect(redirect).not.toHaveBeenCalled();
  });
});

it("sends a signed-in visitor to the Agree screen first when the Terms changed (#3419)", async () => {
  exchange.mockResolvedValue({ access_token: "token", user: { id: "ann" } });
  agreeDestination.mockResolvedValueOnce("/agree?returnTo=%2Fcontinue");
  await expect(
    Home({
      searchParams: Promise.resolve({ returnTo: "/continue?app=events" }),
    })
  ).rejects.toThrow("REDIRECT:/agree?returnTo=%2Fcontinue");
  expect(agreeDestination).toHaveBeenCalledWith(
    "token",
    "/continue?app=events"
  );
});

describe("the return address of the Agree screen", () => {
  const STATE = "verified-handoff-state";
  const NEXT = "REDIRECT:/agree";

  async function handedOver(params: Record<string, string>) {
    exchange.mockResolvedValue({ access_token: "token", user: { id: "ann" } });
    agreeDestination.mockClear();
    agreeDestination.mockResolvedValueOnce("/agree");
    await expect(
      Home({ searchParams: Promise.resolve(params) })
    ).rejects.toThrow(NEXT);
    return agreeDestination.mock.calls.at(0);
  }

  it("names the account that a step before this one confirmed", async () => {
    const returnTo = `/continue?app=salesbus&state=${STATE}&code_challenge=c`;
    expect(await handedOver({ account: "ann", returnTo })).toEqual([
      "token",
      `${returnTo}&account=ann`,
    ]);
  });

  it("names the account for an app that opens without asking", async () => {
    const returnTo = `/continue?app=gmsdash&state=${STATE}`;
    expect(await handedOver({ returnTo })).toEqual([
      "token",
      `${returnTo}&account=ann`,
    ]);
  });

  it("keeps the id of the account that the address was made for", async () => {
    const returnTo = `/continue?app=gmsdash&state=${STATE}&account=ben`;
    expect(await handedOver({ returnTo })).toEqual(["token", returnTo]);
  });

  it("names nobody for an app that still has to ask", async () => {
    const returnTo = `/continue?app=salesbus&state=${STATE}&code_challenge=c`;
    expect(await handedOver({ returnTo })).toEqual(["token", returnTo]);
  });
});

it("shows the app's icon and a row of the other Barrels apps for a Barrels app (#3754)", async () => {
  session.mockResolvedValue(null);
  exchange.mockResolvedValue(null);
  directoryName.mockReturnValueOnce(null);
  fetchAppLabel.mockResolvedValueOnce("Shop Keeper");
  render(
    await Home({
      searchParams: Promise.resolve({
        app: "shopkeeper",
        returnTo: `/continue?app=shopkeeper&state=${"s".repeat(32)}`,
      }),
    })
  );
  expect(screen.getByTestId("app-identity")).toHaveTextContent(
    "You are signing in to Shop Keeper with your Barrels account."
  );
  const row = screen.getByRole("region", { name: "Barrels apps" });
  expect(row).toHaveTextContent("Bookings");
  expect(row).not.toHaveTextContent("Shop Keeper");
});

it("shows the icon and the row on the password screen too", async () => {
  session.mockResolvedValue(null);
  exchange.mockResolvedValue(null);
  directoryName.mockReturnValueOnce(null);
  render(
    await Home({
      searchParams: Promise.resolve({ app: "janitor", method: "password" }),
    })
  );
  expect(screen.getByTestId("app-identity")).toHaveTextContent("Janitor");
  expect(screen.getByRole("region", { name: "Barrels apps" })).toBeVisible();
});

it("shows no icon or app row for another organisation's app or no app", async () => {
  session.mockResolvedValue(null);
  exchange.mockResolvedValue(null);
  render(
    await Home({
      searchParams: Promise.resolve({
        app: "gaa-admin",
        returnTo: "/dashboard",
      }),
    })
  );
  expect(screen.queryByTestId("app-identity")).toBeNull();
  expect(screen.queryByRole("link", { name: PUBLIC_WARNINGS })).toBeNull();
  expect(screen.queryByRole("region", { name: "Barrels apps" })).toBeNull();
});

it("shows the Terms line once on the first screen, below both buttons", async () => {
  render(await Home({ searchParams: Promise.resolve({}) }));
  expect(screen.getAllByText(AGREEMENT)).toHaveLength(1);
  const line = screen.getByText(AGREEMENT);
  const google = screen.getByRole("link", { name: "Continue with Google" });
  expect(google.compareDocumentPosition(line)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
});
