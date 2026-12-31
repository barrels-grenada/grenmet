import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getMyProfile, getMyProfilePhotoOnce, getMyUsernameStatus } = vi.hoisted(
  () => ({
    getMyProfile: vi.fn(),
    getMyProfilePhotoOnce: vi.fn(),
    getMyUsernameStatus: vi.fn(),
  })
);
vi.mock("@/lib/account-profile-api", () => ({ getMyProfile }));
vi.mock("@/lib/profile-photo-api", () => ({ getMyProfilePhotoOnce }));
vi.mock("@/lib/account-username-api", () => ({ getMyUsernameStatus }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/app/profile/actions", () => ({
  saveAddressAction: vi.fn(),
  saveDateOfBirthAction: vi.fn(),
  savePhoneAction: vi.fn(),
  saveNameAction: vi.fn(),
  savePreferredNameAction: vi.fn(),
}));
const loadSecurity = vi.hoisted(() => vi.fn());
const getNewsletter = vi.hoisted(() => vi.fn());
vi.mock("@/app/security/actions", () => ({ loadSecurity }));
vi.mock("@/lib/newsletter-api", () => ({ getNewsletter }));
vi.mock("./actions", () => ({ finishOnboardingAction: vi.fn() }));
vi.mock("@/components/profile-photo/profile-photo-panel", () => ({
  ProfilePhotoPanel: () => <p>photo panel</p>,
}));
vi.mock("@/components/account-page", () => ({
  AccountPage: ({
    children,
    description,
    title,
  }: {
    children: React.ReactNode;
    description?: string;
    title: string;
  }) => (
    <main>
      <h1>{title}</h1>
      <p>{description}</p>
      {children}
    </main>
  ),
}));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "kezia@example.com",
    name: "kezia",
    userId: "11111111-1111-4111-8111-111111111111",
  })),
}));

import WelcomePage from "./page";

const EARLIER = /cannot move it earlier/u;
const ADD_AGAIN = /cannot add one again/u;
const NICKNAME = /nickname or the name you go by/u;
const ONLY_YOU = /Only you see it/u;
const PURPOSE = /Businesses you book with see it/u;
const NEW = {
  email: "kezia@example.com",
  first_name: "kezia",
  last_name: "",
  name_is_placeholder: true,
  phone: null,
};

function open(step?: string) {
  return WelcomePage({ searchParams: Promise.resolve(step ? { step } : {}) });
}

beforeEach(() => {
  getMyProfile.mockResolvedValue(NEW);
  getMyProfilePhotoOnce.mockResolvedValue(null);
  getMyUsernameStatus.mockResolvedValue({ state: "fix" });
  loadSecurity.mockResolvedValue({ email_verified: true });
  getNewsletter.mockResolvedValue({ status: "none" });
});
afterEach(cleanup);

describe("WelcomePage", () => {
  it("starts a new account on the name step with progress and a purpose line", async () => {
    render(await open());

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "What should we call you?",
      })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("First name")).toHaveValue("");
    expect(screen.getByText("Profile 33% complete")).toBeInTheDocument();
    expect(screen.getByText("Step 1 of 7")).toBeInTheDocument();
    expect(screen.getByText(PURPOSE)).toBeInTheDocument();
  });

  it("asks for the newsletter with the name, unticked", async () => {
    render(await open());
    expect(
      screen.getByRole("checkbox", { name: "Send me the Barrels newsletter" })
    ).not.toBeChecked();
  });

  it.each([
    ["the address is not proven", { email_verified: false }, "none"],
    ["the person is on it already", { email_verified: true }, "confirmed"],
  ])("does not ask for the newsletter when %s", async (_, security, status) => {
    loadSecurity.mockResolvedValue(security);
    getNewsletter.mockResolvedValue({ status });
    render(await open());
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("keeps the name step when the newsletter cannot be read", async () => {
    getNewsletter.mockRejectedValue(new Error("down"));
    render(await open());
    expect(screen.getByLabelText("First name")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("skips a step with a plain link to the next one", async () => {
    render(await open("name"));

    expect(
      screen.getByRole("link", { name: "Skip this step" })
    ).toHaveAttribute("href", "/welcome?step=preferred");
    expect(screen.getByRole("link", { name: "Skip" })).toHaveAttribute(
      "href",
      "/welcome?step=preferred"
    );
    cleanup();

    render(await open("preferred"));
    expect(
      screen.getByRole("link", { name: "Skip this step" })
    ).toHaveAttribute("href", "/welcome?step=phone");
    expect(screen.getByRole("link", { name: "Skip" })).toHaveAttribute(
      "href",
      "/welcome?step=phone"
    );
    cleanup();

    render(await open("phone"));
    expect(
      screen.getByRole("link", { name: "Skip this step" })
    ).toHaveAttribute("href", "/welcome?step=address");
    expect(
      screen.getByRole("button", { name: "Skip setup, go to my account" })
    ).toBeInTheDocument();
  });

  it("shows the preferred-name step with its purpose beside the field", async () => {
    getMyProfile.mockResolvedValue({ ...NEW, preferred_name: "Zoë" });
    render(await open("preferred"));

    const field = screen.getByLabelText("Preferred name (optional)");
    expect(field).toHaveValue("Zoë");
    expect(field).toHaveAccessibleDescription(NICKNAME);
    expect(screen.getByText(ONLY_YOU)).toBeInTheDocument();
  });

  it("shows the phone, photo and preferences steps", async () => {
    render(await open("phone"));
    expect(screen.getByLabelText("Phone number")).toBeInTheDocument();
    cleanup();

    render(await open("dob"));
    expect(
      screen.getByRole("heading", { level: 1, name: "Add your date of birth" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Date of birth")).toBeInTheDocument();
    expect(screen.getByText(EARLIER)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Skip this step" })
    ).toHaveAttribute("href", "/welcome?step=photo");
    cleanup();

    render(await open("photo"));
    expect(screen.getByText("photo panel")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/welcome?step=preferences"
    );
    cleanup();

    render(await open("preferences"));
    expect(
      screen.getByRole("link", { name: "Open notification preferences" })
    ).toHaveAttribute("href", "/notifications");
    expect(screen.getByRole("button", { name: "Finish" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Skip this step" })).toBeNull();
  });

  it("never offers Remove on the onboarding date step, even with a date set", async () => {
    getMyProfile.mockResolvedValue({ ...NEW, date_of_birth: "1990-05-17" });

    render(await open("dob"));

    expect(screen.getByLabelText("Date of birth")).toHaveValue("1990-05-17");
    expect(
      screen.queryByRole("button", { name: "Remove date of birth" })
    ).toBeNull();
  });

  it("does not offer the date field to a person who removed their date", async () => {
    getMyProfile.mockResolvedValue({
      ...NEW,
      date_of_birth: null,
      date_of_birth_ever_set: true,
    });

    render(await open("dob"));

    expect(screen.queryByLabelText("Date of birth")).toBeNull();
    expect(screen.getByText(ADD_AGAIN)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Skip this step" })
    ).toHaveAttribute("href", "/welcome?step=photo");
  });

  it("shows an optional address step that works without scripts", async () => {
    render(await open("address"));

    expect(
      screen.getByRole("heading", { level: 1, name: "Add your address" })
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Street and number")).toHaveValue("");
    expect(screen.getByLabelText("Town or village")).toHaveValue("");
    const parish = screen.getByLabelText("Parish or island");
    expect(within(parish).getAllByRole("option")).toHaveLength(9);
    expect(
      within(parish).getByRole("option", { name: "Carriacou" })
    ).toHaveValue("CARRIACOU");
    expect(
      screen.getByRole("button", { name: "Save address" })
    ).toBeInTheDocument();
    // Skipping is a plain link, and a save carries the flow marker.
    expect(screen.getByRole("link", { name: "Skip" })).toHaveAttribute(
      "href",
      "/welcome?step=dob"
    );
    expect(
      screen.getByRole("link", { name: "Skip this step" })
    ).toHaveAttribute("href", "/welcome?step=dob");
    expect(document.querySelector('input[name="onboarding"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Remove address" })).toBeNull();
  });

  it("fills the address step from the stored address", async () => {
    getMyProfile.mockResolvedValue({
      ...NEW,
      address: {
        line_1: "12 Grand Anse Road",
        line_2: null,
        parish: "SAINT_ANDREW",
        town: "Grenville",
      },
      first_name: "Kezia",
      name_is_placeholder: false,
      phone: "+14734401234",
    });

    render(await open("address"));

    expect(screen.getByLabelText("Street and number")).toHaveValue(
      "12 Grand Anse Road"
    );
    expect(screen.getByLabelText("Parish or island")).toHaveValue(
      "SAINT_ANDREW"
    );
    expect(
      screen.getByRole("button", { name: "Remove address" })
    ).toBeInTheDocument();
  });

  it("resumes at the address once name and phone are filled", async () => {
    getMyProfile.mockResolvedValue({
      ...NEW,
      first_name: "Kezia",
      name_is_placeholder: false,
      phone: "+14734401234",
    });

    render(await open());

    expect(
      screen.getByRole("heading", { level: 1, name: "Add your address" })
    ).toBeInTheDocument();
  });

  it("resumes at the first empty field and ignores an unknown step", async () => {
    getMyProfile.mockResolvedValue({
      ...NEW,
      first_name: "Kezia",
      name_is_placeholder: false,
    });

    render(await open("//evil.example"));

    expect(
      screen.getByRole("heading", { level: 1, name: "Add a phone number" })
    ).toBeInTheDocument();
  });

  it("still opens when the photo and username reads fail", async () => {
    getMyProfilePhotoOnce.mockRejectedValue(new Error("down"));
    getMyUsernameStatus.mockRejectedValue(new Error("down"));

    render(await open("name"));

    expect(screen.getByText("Profile 20% complete")).toBeInTheDocument();
  });
});
