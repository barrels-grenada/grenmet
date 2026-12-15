import { cleanup, render, screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { reportError } from "@/lib/report-error";
import AccountHomePage from "./page";

// The security read feeds only the "confirm your email" line; stubbed here.
vi.mock("./security/actions", () => ({
  loadSecurity: vi.fn(async () => ({ email_verified: true })),
}));

vi.mock("@/components/account-launcher", () => ({
  AccountLauncher: () => null,
}));
const { dismissed, redirect } = vi.hoisted(() => ({
  dismissed: { value: true },
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      dismissed.value && name === "account_onboarding_done"
        ? { name, value: "1" }
        : undefined,
  }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "kezia@example.com",
    name: "kezia",
    userId: "11111111-1111-4111-8111-111111111111",
  })),
}));
vi.mock("next/navigation", () => ({
  redirect,
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));

const API = "http://localhost:8000/api/v1";
const NO_QUERY = { searchParams: Promise.resolve({}) };
const DONE_COUNT = /of 4 done/u;
const PROFILE = {
  email: "kezia@example.com",
  first_name: "kezia",
  last_name: "",
  name_is_placeholder: true,
  phone: null,
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

const USERNAME_FIX = () =>
  HttpResponse.json({
    can_change: true,
    change_allowed_until: "2026-12-20T08:00:00Z",
    state: "fix",
    suggestions: [],
    username: "kezia",
  });

function serve(
  profile: Response,
  photo: Response,
  username: Response = USERNAME_FIX()
): void {
  server.use(
    http.get(`${API}/auth/users/me/profile`, () => profile),
    http.get(`${API}/auth/users/me/username`, () => username),
    http.get(`${API}/profile-images/me`, () => photo),
    http.get(`${API}/auth/users/me/newsletter`, () => NEWSLETTER_NONE())
  );
}

const NEWSLETTER_NONE = () =>
  HttpResponse.json({
    list_key: "barrels",
    list_name: "Barrels Grenada",
    status: "none",
  });
const SAVE_FAILED = /couldn't save that/u;

const NO_PHOTO = () => HttpResponse.json({ detail: "none" }, { status: 404 });

const COMPLETE = {
  ...PROFILE,
  address: {
    line_1: "12 Grand Anse Road",
    line_2: null,
    parish: "SAINT_GEORGE",
    town: "St. George's",
  },
  first_name: "Kezia",
  last_name: "Mitchell",
  name_is_placeholder: false,
  phone: "+14734401234",
};
const PHOTO = () =>
  HttpResponse.json({
    sizes: [256],
    updated_at: "2026-11-01T10:00:00Z",
    user_id: "11111111-1111-4111-8111-111111111111",
    version: "v7",
  });

const CARD_GROUPS = [
  "Personal info",
  "Security & sign-in",
  "Bookings & tickets",
  "Organisations & roles",
  "Data & privacy",
];
const PERSONAL_INFO_ROW = /^Personal info/u;
const APPEARANCE_ROW = /^Appearance/u;

function headings(): (string | null)[] {
  return (
    screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent)
      // The newsletter switch is checked by its own tests.
      .filter((text) => text !== "Barrels newsletter")
  );
}

describe("AccountHomePage", () => {
  it("shows the remaining steps above the cards while the profile is incomplete", async () => {
    serve(HttpResponse.json(PROFILE), NO_PHOTO());

    render(await AccountHomePage(NO_QUERY));

    // The sign-up's stand-in name is not shown as the person's name.
    expect(
      screen.getByRole("heading", { level: 1, name: "kezia@example.com" })
    ).toBeInTheDocument();
    expect(headings()).toEqual(["Finish your profile", ...CARD_GROUPS]);
    expect(screen.getByText("2 of 6 done")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add your name" })).toHaveAttribute(
      "href",
      "/profile/name"
    );
    expect(
      screen.getByRole("link", { name: "Add a phone number" })
    ).toHaveAttribute("href", "/profile/phone");
    expect(screen.getByRole("link", { name: "Add a photo" })).toHaveAttribute(
      "href",
      "/profile#profile-photo"
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it("sends a new account to onboarding until it is skipped on this device", async () => {
    serve(HttpResponse.json(PROFILE), NO_PHOTO());
    dismissed.value = false;
    try {
      await expect(AccountHomePage(NO_QUERY)).rejects.toThrow(
        "REDIRECT /welcome"
      );
    } finally {
      dismissed.value = true;
    }
  });

  it("does not send a new account to onboarding once it skipped on any device", async () => {
    serve(
      HttpResponse.json({ ...PROFILE, onboarding_skipped: true }),
      NO_PHOTO()
    );
    dismissed.value = false;
    try {
      render(await AccountHomePage(NO_QUERY));
      expect(redirect).not.toHaveBeenCalled();
    } finally {
      dismissed.value = true;
    }
  });

  it("greets the person by their preferred name", async () => {
    serve(HttpResponse.json({ ...COMPLETE, preferred_name: "Zoë" }), PHOTO());

    render(await AccountHomePage(NO_QUERY));

    expect(
      screen.getByRole("heading", { level: 1, name: "Zoë" })
    ).toBeInTheDocument();
  });

  it("does not send a named account to onboarding", async () => {
    serve(HttpResponse.json(COMPLETE), PHOTO());
    dismissed.value = false;
    try {
      render(await AccountHomePage(NO_QUERY));
      expect(redirect).not.toHaveBeenCalled();
    } finally {
      dismissed.value = true;
    }
  });

  it("shows the percent complete and a way into the steps", async () => {
    serve(HttpResponse.json(PROFILE), NO_PHOTO());

    render(await AccountHomePage(NO_QUERY));

    expect(screen.getByText("Profile 33% complete")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Set up step by step" })
    ).toHaveAttribute("href", "/welcome");
  });

  it("shows no checklist once the profile is complete", async () => {
    serve(HttpResponse.json(COMPLETE), PHOTO());

    render(await AccountHomePage(NO_QUERY));

    expect(
      screen.getByRole("heading", { level: 1, name: "Kezia Mitchell" })
    ).toBeInTheDocument();
    expect(headings()).toEqual(CARD_GROUPS);
    expect(screen.queryByText("Profile complete")).toBeNull();
    expect(screen.queryByText(DONE_COUNT)).toBeNull();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("keeps the hero, search, shortcuts and cards, and nothing to fill in", async () => {
    serve(HttpResponse.json(COMPLETE), PHOTO());

    render(await AccountHomePage(NO_QUERY));

    // The edit-photo badge and the Personal info row open the new page.
    expect(screen.getByRole("link", { name: "Edit photo" })).toHaveAttribute(
      "href",
      "/profile#profile-photo"
    );
    expect(
      within(screen.getByRole("region", { name: "Personal info" })).getByRole(
        "link",
        { name: PERSONAL_INFO_ROW }
      )
    ).toHaveAttribute("href", "/profile");
    expect(screen.getByRole("link", { name: APPEARANCE_ROW })).toHaveAttribute(
      "href",
      "/appearance"
    );
    expect(
      screen.getAllByRole("searchbox", { name: "Search your Barrels account" })
    ).toHaveLength(1);
    for (const chip of [
      "Password",
      "Your devices",
      "Two-step sign-in",
      "Bookings",
      "Rewards",
    ]) {
      expect(
        screen.getAllByRole("link", { name: chip }).length
      ).toBeGreaterThan(0);
    }
    expect(screen.queryByText("Coming soon")).toBeNull();
    expect(screen.getByRole("button", { name: "Search" })).toBeInTheDocument();

    // Moved off home (#2476): the photo editor, the theme and the details.
    expect(document.getElementById("profile-photo")).toBeNull();
    expect(document.getElementById("appearance")).toBeNull();
    expect(screen.queryByLabelText("Upload photo")).toBeNull();
    expect(screen.queryByLabelText("Replace photo")).toBeNull();
    expect(screen.queryByRole("button", { name: "Light" })).toBeNull();
    expect(screen.queryByText("Member since")).toBeNull();
    expect(screen.queryByText("Username")).toBeNull();
  });

  it("marks Home in the navigation and lists Personal info beside it", async () => {
    serve(HttpResponse.json(COMPLETE), PHOTO());

    render(await AccountHomePage(NO_QUERY));

    const nav = within(screen.getByRole("navigation", { name: "Account" }));
    expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(nav.getByRole("link", { name: "Personal info" })).toHaveAttribute(
      "href",
      "/profile"
    );
    // The home page itself offers no "Account home" link back to itself.
    expect(screen.queryByRole("link", { name: "Account home" })).toBeNull();
  });

  it("no longer shows a saved line: that belongs to Personal info", async () => {
    serve(HttpResponse.json(COMPLETE), PHOTO());

    render(await AccountHomePage(NO_QUERY));

    expect(screen.queryByText("Name saved.")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps the checklist when the photo could not be checked", async () => {
    serve(
      HttpResponse.json(COMPLETE),
      HttpResponse.json({ detail: "boom" }, { status: 500 })
    );

    render(await AccountHomePage(NO_QUERY));

    expect(screen.getByText("5 of 6 done")).toBeInTheDocument();
    expect(
      screen.getByText("We could not check your photo just now.")
    ).toBeInTheDocument();
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "account-profile-photo"
    );
  });

  it("reports a profile that cannot be read and still shows the cards", async () => {
    serve(HttpResponse.json({ detail: "boom" }, { status: 500 }), NO_PHOTO());

    render(await AccountHomePage(NO_QUERY));

    // Whether anything is left to do is unknown, so no checklist is shown.
    expect(headings()).toEqual(CARD_GROUPS);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "account-profile"
    );
  });

  it("keeps the checklist open until the username is chosen", async () => {
    serve(
      HttpResponse.json(COMPLETE),
      PHOTO(),
      HttpResponse.json({
        can_change: true,
        change_allowed_until: null,
        state: "first",
        suggestions: ["kezia.mitchell"],
        username: "kezia-1a2b3c",
      })
    );

    render(await AccountHomePage(NO_QUERY));

    expect(headings()).toEqual(["Finish your profile", ...CARD_GROUPS]);
    expect(
      screen.getByRole("link", { name: "Choose your username" })
    ).toHaveAttribute("href", "/profile/username");
  });

  it("offers the newsletter switch, unticked, to a verified account", async () => {
    serve(HttpResponse.json(PROFILE), NO_PHOTO());
    render(await AccountHomePage(NO_QUERY));

    const box = screen.getByRole("checkbox", {
      name: "Send me the Barrels newsletter",
    });
    expect((box as HTMLInputElement).checked).toBe(false);
  });

  it("shows the switch ticked when the newsletter is confirmed, with the saved message", async () => {
    serve(HttpResponse.json(PROFILE), NO_PHOTO());
    server.use(
      http.get(`${API}/auth/users/me/newsletter`, () =>
        HttpResponse.json({
          list_key: "barrels",
          list_name: "Barrels Grenada",
          status: "confirmed",
        })
      )
    );
    render(
      await AccountHomePage({
        searchParams: Promise.resolve({ newsletter: "failed" }),
      })
    );

    const box = screen.getByRole("checkbox", {
      name: "Send me the Barrels newsletter",
    });
    expect((box as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(SAVE_FAILED)).toBeTruthy();
  });

  it("hides the switch, and says nothing, when the choice cannot be read", async () => {
    serve(HttpResponse.json(PROFILE), NO_PHOTO());
    server.use(
      http.get(`${API}/auth/users/me/newsletter`, () =>
        HttpResponse.json({ detail: "down" }, { status: 500 })
      )
    );
    render(await AccountHomePage(NO_QUERY));

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "account-newsletter-read"
    );
  });
});
