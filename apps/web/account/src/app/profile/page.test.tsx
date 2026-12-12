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
import PersonalInfoPage from "./page";

vi.mock("@/app/staff-access/actions", () => ({
  requestStaffAccessAction: vi.fn(),
}));
vi.mock("@/components/account-page", () => ({
  AccountPage: ({
    children,
    current,
    title,
  }: {
    children: React.ReactNode;
    current: string;
    title: string;
  }) => (
    <main data-current={current}>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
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
  useRouter: () => ({ refresh: vi.fn() }),
}));

const API = "http://localhost:8000/api/v1";
const STAFF_NOTE = /managed in GAA Admin/u;
const PROFILE = {
  email: "kezia@example.com",
  first_name: "Kezia",
  last_name: "Mitchell",
  name_is_placeholder: false,
  phone: "+14734401234",
};
const USER = {
  created_at: "2026-10-07T08:00:00Z",
  email: "kezia@example.com",
  first_name: "Kezia",
  full_name: "Kezia Mitchell",
  id: "11111111-1111-4111-8111-111111111111",
  last_name: "Mitchell",
  registration_pending: true,
  updated_at: "2026-10-07T08:00:00Z",
  username: "kezia",
};
const PHOTO = {
  sizes: [256],
  updated_at: "2026-11-01T10:00:00Z",
  user_id: "11111111-1111-4111-8111-111111111111",
  version: "v7",
};
const BOOM = () => HttpResponse.json({ detail: "boom" }, { status: 500 });
const NO_PHOTO = () => HttpResponse.json({ detail: "none" }, { status: 404 });

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

const USERNAME_STATUS = (state: "first" | "fix" | "locked") =>
  HttpResponse.json({
    can_change: state !== "locked",
    change_allowed_until: null,
    state,
    suggestions: [],
    username: "kezia",
  });

function serve(
  replies: {
    photo?: Response;
    profile?: Response;
    user?: Response;
    username?: Response;
  } = {}
): void {
  server.use(
    http.get(
      `${API}/auth/users/me/username`,
      () => replies.username ?? USERNAME_STATUS("locked")
    ),
    http.get(
      `${API}/auth/users/me/profile`,
      () => replies.profile ?? HttpResponse.json(PROFILE)
    ),
    http.get(
      `${API}/auth/users/me`,
      () => replies.user ?? HttpResponse.json(USER)
    ),
    http.get(`${API}/profile-images/me`, () => replies.photo ?? NO_PHOTO())
  );
}

/** The row of "Details" with this title. */
function detail(title: string): HTMLElement {
  const details = screen.getByRole("region", { name: "Details" });
  const row = within(details)
    .getByRole("heading", { level: 3, name: title })
    .closest(".py-5");
  if (!(row instanceof HTMLElement)) throw new Error(`row ${title} missing`);
  return row;
}

describe("PersonalInfoPage", () => {
  it("shows the photo block, then a row per detail with its edit link", async () => {
    serve({ photo: HttpResponse.json(PHOTO) });

    render(await PersonalInfoPage());

    expect(
      screen.getByRole("heading", { level: 1, name: "Personal info" })
    ).toBeInTheDocument();
    expect(screen.getByRole("main").dataset.current).toBe("profile");
    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent)
    ).toEqual(["Profile photo", "Details", "Staff access"]);
    // `/profile#profile-photo` lands on the photo block.
    expect(document.getElementById("profile-photo")).toContainElement(
      screen.getByLabelText("Replace photo")
    );

    const details = screen.getByRole("region", { name: "Details" });
    expect(
      within(details)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent)
    ).toEqual([
      "Name",
      "Email",
      "Phone number",
      "Address",
      "Date of birth",
      "Username",
      "Member since",
    ]);

    expect(detail("Name")).toHaveTextContent("Kezia Mitchell");
    expect(
      within(detail("Name")).getByRole("link", { name: "Edit name" })
    ).toHaveAttribute("href", "/profile/name");
    expect(detail("Email")).toHaveTextContent("kezia@example.com");
    expect(
      within(detail("Email")).getByRole("link", { name: "Change email" })
    ).toHaveAttribute("href", "/security");
    expect(detail("Phone number")).toHaveTextContent("+14734401234");
    expect(
      within(detail("Phone number")).getByRole("link", {
        name: "Change phone number",
      })
    ).toHaveAttribute("href", "/profile/phone");
    expect(detail("Address")).toHaveTextContent("Not set");
    expect(
      within(detail("Address")).getByRole("link", { name: "Add your address" })
    ).toHaveAttribute("href", "/profile/address");
    expect(detail("Username")).toHaveTextContent("@kezia");
    expect(within(detail("Username")).queryByRole("link")).toBeNull();
    expect(detail("Member since")).toHaveTextContent("2026");
    expect(within(detail("Member since")).queryByRole("link")).toBeNull();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("shows a stored address on one line with a change link", async () => {
    serve({
      profile: HttpResponse.json({
        ...PROFILE,
        address: {
          line_1: "12 Grand Anse Road",
          line_2: "Flat 2",
          parish: "CARRIACOU",
          town: "Hillsborough",
        },
      }),
      user: HttpResponse.json(USER),
    });

    render(await PersonalInfoPage());

    expect(detail("Address")).toHaveTextContent(
      "12 Grand Anse Road, Flat 2, Hillsborough, Carriacou, Grenada"
    );
    expect(
      within(detail("Address")).getByRole("link", { name: "Change address" })
    ).toHaveAttribute("href", "/profile/address");
  });

  it("offers to add a name and a phone number, and hides a made-up name", async () => {
    serve({
      profile: HttpResponse.json({
        ...PROFILE,
        first_name: "kezia",
        last_name: "",
        name_is_placeholder: true,
        phone: null,
      }),
      user: HttpResponse.json({ ...USER, username: "" }),
    });

    render(await PersonalInfoPage());

    expect(detail("Name")).toHaveTextContent("Not set");
    expect(
      within(detail("Name")).getByRole("link", { name: "Add your name" })
    ).toHaveAttribute("href", "/profile/name");
    expect(detail("Phone number")).toHaveTextContent("Not set");
    expect(
      within(detail("Phone number")).getByRole("link", {
        name: "Add a phone number",
      })
    ).toHaveAttribute("href", "/profile/phone");
    expect(detail("Username")).toHaveTextContent("Not set");
    expect(screen.getByLabelText("Upload photo")).toBeInTheDocument();
  });

  it("says what was saved from a fixed code and echoes nothing else", async () => {
    serve();
    render(
      await PersonalInfoPage({
        searchParams: Promise.resolve({ saved: "phone-removed" }),
      })
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Phone number removed."
    );
    cleanup();

    serve();
    render(
      await PersonalInfoPage({
        searchParams: Promise.resolve({ saved: "<b>anything</b>" }),
      })
    );
    expect(screen.queryByRole("status")).toBeNull();
    cleanup();

    serve();
    render(
      await PersonalInfoPage({
        searchParams: Promise.resolve({ saved: "constructor" }),
      })
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reports a profile that cannot be read and keeps the other rows", async () => {
    serve({ profile: BOOM() });

    render(await PersonalInfoPage());

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load all of your details just now."
    );
    expect(detail("Name")).toHaveTextContent("Could not be loaded just now.");
    expect(detail("Phone number")).toHaveTextContent(
      "Could not be loaded just now."
    );
    // The editors still open, and what did load is shown.
    expect(
      within(detail("Name")).getByRole("link", { name: "Edit name" })
    ).toHaveAttribute("href", "/profile/name");
    expect(detail("Email")).toHaveTextContent("kezia@example.com");
    expect(detail("Username")).toHaveTextContent("@kezia");
    expect(screen.getByLabelText("Upload photo")).toBeInTheDocument();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "account-personal-info-profile"
    );
  });

  it("reports an account record that cannot be read and keeps the profile rows", async () => {
    serve({ user: BOOM() });

    render(await PersonalInfoPage());

    expect(detail("Name")).toHaveTextContent("Kezia Mitchell");
    expect(detail("Username")).toHaveTextContent(
      "Could not be loaded just now."
    );
    expect(detail("Member since")).toHaveTextContent(
      "Could not be loaded just now."
    );
    expect(screen.queryByRole("region", { name: "Staff access" })).toBeNull();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "account-personal-info-user"
    );
  });

  it("reports a photo that cannot be checked and still shows the details", async () => {
    serve({ photo: BOOM() });

    render(await PersonalInfoPage());

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not check your current photo just now."
    );
    expect(detail("Name")).toHaveTextContent("Kezia Mitchell");
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "account-personal-info-photo"
    );
  });

  it("shows approved staff neither the GAA Admin note nor the request", async () => {
    serve({
      user: HttpResponse.json({ ...USER, registration_pending: false }),
    });

    render(await PersonalInfoPage());

    expect(screen.queryByText(STAFF_NOTE)).toBeNull();
    expect(screen.queryByRole("link", { name: "Open GAA Admin" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Staff access" })).toBeNull();
  });
});

describe("PersonalInfoPage username row", () => {
  it("offers the free first choice", async () => {
    serve({ username: USERNAME_STATUS("first") });

    render(await PersonalInfoPage());

    expect(
      within(detail("Username")).getByRole("link", {
        name: "Choose your username",
      })
    ).toHaveAttribute("href", "/profile/username");
  });

  it("offers the one fix, and nothing once it is locked", async () => {
    serve({ username: USERNAME_STATUS("fix") });
    render(await PersonalInfoPage());
    expect(
      within(detail("Username")).getByRole("link", { name: "Change username" })
    ).toHaveAttribute("href", "/profile/username");
    cleanup();

    serve({ username: USERNAME_STATUS("locked") });
    render(await PersonalInfoPage());
    expect(within(detail("Username")).queryByRole("link")).toBeNull();
  });
});
