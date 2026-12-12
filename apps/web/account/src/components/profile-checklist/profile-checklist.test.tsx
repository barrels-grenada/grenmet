import type { AccountProfilePublic } from "@barrelsgd/api-client";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProfileChecklist } from "./profile-checklist";

const NAMELESS: AccountProfilePublic = {
  email: "kezia@example.com",
  first_name: "kezia",
  last_name: "",
  name_is_placeholder: true,
  phone: null,
};
const ADDRESS = {
  line_1: "12 Grand Anse Road",
  line_2: null,
  parish: "SAINT_GEORGE",
  town: "St. George's",
} as const;
const NAMED: AccountProfilePublic = {
  ...NAMELESS,
  first_name: "Kezia",
  last_name: "Mitchell",
  name_is_placeholder: false,
};

const VERIFY_WORD = /verif/iu;
const ALL_DONE = /^5 of 5 done/u;

afterEach(cleanup);

function rows(): HTMLElement[] {
  return within(screen.getByRole("list")).getAllByRole("listitem");
}

function row(index: number): HTMLElement {
  const found = rows()[index];
  if (!found) throw new Error(`row ${index} missing`);
  return found;
}

describe("ProfileChecklist", () => {
  it("shows only the email as done after a quick sign-up", () => {
    render(<ProfileChecklist hasPhoto={false} profile={NAMELESS} />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Finish your profile" })
    ).toBeInTheDocument();
    expect(screen.getByText("1 of 5 done")).toBeInTheDocument();
    expect(rows()).toHaveLength(5);

    expect(row(0)).toHaveTextContent("Email (done)");
    expect(row(0)).toHaveTextContent("kezia@example.com");
    expect(within(row(0)).queryByRole("link")).toBeNull();

    // The made-up name is not shown back as the person's name.
    expect(row(1)).toHaveTextContent("Your name (to do)");
    expect(
      within(row(1)).getByRole("link", { name: "Add your name" })
    ).toHaveAttribute("href", "/profile/name");
    expect(row(2)).toHaveTextContent("Phone number (to do)");
    expect(
      within(row(2)).getByRole("link", { name: "Add a phone number" })
    ).toHaveAttribute("href", "/profile/phone");
    expect(row(3)).toHaveTextContent("Address (to do)");
    expect(
      within(row(3)).getByRole("link", { name: "Add your address" })
    ).toHaveAttribute("href", "/profile/address");
    expect(row(4)).toHaveTextContent("Photo (to do)");
    expect(
      within(row(4)).getByRole("link", { name: "Add a photo" })
    ).toHaveAttribute("href", "/profile#profile-photo");
  });

  it("shows the value and a change action on each finished row", () => {
    render(
      <ProfileChecklist
        hasPhoto={false}
        profile={{ ...NAMED, phone: "+14734401234" }}
      />
    );

    expect(screen.getByText("3 of 5 done")).toBeInTheDocument();
    expect(row(1)).toHaveTextContent("Your name (done)");
    expect(row(1)).toHaveTextContent("Kezia Mitchell");
    expect(
      within(row(1)).getByRole("link", { name: "Edit name" })
    ).toHaveAttribute("href", "/profile/name");
    expect(row(2)).toHaveTextContent("+14734401234");
    expect(
      within(row(2)).getByRole("link", { name: "Change phone number" })
    ).toHaveAttribute("href", "/profile/phone");
    expect(row(4)).toHaveTextContent("Photo (to do)");
    // Nothing is said about verifying the number.
    expect(screen.queryByText(VERIFY_WORD)).toBeNull();
  });

  it("renders nothing once every step is done", () => {
    const { container } = render(
      <ProfileChecklist
        hasPhoto
        profile={{ ...NAMED, address: ADDRESS, phone: "+14734401234" }}
      />
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText(ALL_DONE)).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("offers a photo change on the Personal info page while a step is left", () => {
    render(<ProfileChecklist hasPhoto profile={NAMED} />);

    expect(screen.getByText("3 of 5 done")).toBeInTheDocument();
    expect(
      within(row(4)).getByRole("link", { name: "Change photo" })
    ).toHaveAttribute("href", "/profile#profile-photo");
  });

  it("does not count a photo that could not be checked", () => {
    render(<ProfileChecklist hasPhoto={null} profile={NAMED} />);

    expect(screen.getByText("2 of 5 done")).toBeInTheDocument();
    expect(row(4)).toHaveTextContent("We could not check your photo just now.");
  });

  it("gives every action a 44 px target and a visible focus ring", () => {
    render(<ProfileChecklist hasPhoto={false} profile={NAMELESS} />);

    for (const link of screen.getAllByRole("link")) {
      expect(link.className).toContain("min-h-11");
      expect(link.className).toContain("focus-visible:ring-2");
    }
  });
});
