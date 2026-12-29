// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { getPublicBusinesses } from "@/lib/public-businesses";
import BusinessError from "./[slug]/error";
import BusinessLayout from "./[slug]/layout";
import HomePage from "./page";

vi.mock("@/lib/public-businesses", () => ({ getPublicBusinesses: vi.fn() }));
vi.mock("@/lib/business-signup", () => ({
  getSignupStatus: vi.fn(() =>
    Promise.resolve({ enabled: false, trialDays: 30 })
  ),
}));
// The home page's account control is an async server component that reads the
// session; this test is about the support mailbox, so it stands in a link.
vi.mock("@/components/account-control", () => ({
  AccountControl: () => <a href="/signin?returnTo=%2F">Sign in</a>,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: React.ReactNode;
    href: string;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const SUPPORT = "support@barrels.gd";
const BUSINESS_CONTACT = /contact the business directly/u;

async function renderLayout() {
  return render(
    await BusinessLayout({
      children: <p>Page body</p>,
      params: Promise.resolve({ slug: "sea-salt-spa" }),
    })
  );
}

describe("Barrels support address on bookings pages", () => {
  it("links the contact page, not the mailbox, from the public business footer", async () => {
    await renderLayout();
    expect(
      screen.getByRole("link", { name: "Contact Barrels" })
    ).toHaveAttribute("href", "https://barrels.gd/contact/");
    expect(screen.queryByRole("link", { name: SUPPORT })).toBeNull();
  });

  it("links the terms and privacy pages from the public business footer", async () => {
    await renderLayout();
    expect(
      screen.getByRole("link", { name: "Terms of service" })
    ).toHaveAttribute("href", "https://barrels.gd/terms");
    expect(
      screen.getByRole("link", { name: "Privacy policy" })
    ).toHaveAttribute("href", "https://barrels.gd/privacy");
  });

  it("offers the privacy choices from the public business footer", async () => {
    await renderLayout();
    const footer = screen.getByRole("contentinfo");
    expect(
      within(footer).getByRole("button", { name: "Privacy choices" })
    ).toBeInTheDocument();
  });

  it("links the mailbox from the error fallback next to the business contact text", () => {
    render(<BusinessError retry={() => undefined} />);
    expect(screen.getByText(BUSINESS_CONTACT)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: SUPPORT })).toHaveAttribute(
      "href",
      "mailto:support@barrels.gd"
    );
  });

  it("links the mailbox from the Barrels Bookings home page", async () => {
    vi.mocked(getPublicBusinesses).mockResolvedValue({
      items: [],
      page: 1,
      has_more: false,
      categories: [],
    });
    render(await HomePage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("link", { name: SUPPORT })).toHaveAttribute(
      "href",
      "mailto:support@barrels.gd"
    );
    // The home page has no footer: the privacy choices sit under the mailbox.
    expect(
      screen.getByRole("button", { name: "Privacy choices" })
    ).toBeInTheDocument();
  });
});
