import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Footer } from "@/components/footer";
import { isUnfinishedPath } from "@/lib/nav-sections";

const PATH_START = /^M/u;
const EMAIL_OR_BROWSER = /email or browser notifications/u;
const NO_APP = /the app/u;

describe("Footer", () => {
  it("opens with the alerts sign-up and emergency advice", () => {
    render(<Footer />);
    const alerts = screen.getByRole("region", {
      name: "Get official alerts first",
    });
    expect(
      within(alerts).getByRole("link", { name: "Get alerts" })
    ).toHaveAttribute("href", "/alerts/get-alerts");
    // Email and browser notifications are the channels offered; there is no app yet.
    expect(within(alerts).getByText(EMAIL_OR_BROWSER)).toBeVisible();
    expect(within(alerts).queryByText(NO_APP)).not.toBeInTheDocument();
    const emergency = screen.getByRole("region", { name: "In an emergency" });
    expect(emergency).toHaveTextContent("Call 911");
  });

  it("lists the published contact details as tap-to-call and email links", () => {
    render(<Footer />);
    expect(
      screen.getByRole("link", { name: "Main line +1 473 444 4142" })
    ).toHaveAttribute("href", "tel:+14734444142");
    expect(
      screen.getByRole("link", { name: "meteorology@gaa.gd" })
    ).toHaveAttribute("href", "mailto:meteorology@gaa.gd");
  });

  it("gives phone and social targets a 44 px minimum box (WCAG 2.5.5)", () => {
    render(<Footer />);
    const call = screen.getByRole("link", {
      name: "Main line +1 473 444 4142",
    });
    expect(call.className).toContain("min-h-11");
    const list = screen.getByRole("list", { name: "GMS on social media" });
    for (const link of within(list).getAllByRole("link")) {
      expect(link.className).toContain("size-11");
    }
  });

  it("names each social network", () => {
    render(<Footer />);
    const list = screen.getByRole("list", { name: "GMS on social media" });
    const links = within(list).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
      "GMS on Facebook",
      "GMS on Instagram",
      "GMS on WhatsApp",
    ]);
  });

  it("links to an account, never to a network's front page", () => {
    render(<Footer />);
    const list = screen.getByRole("list", { name: "GMS on social media" });
    for (const link of within(list).getAllByRole("link")) {
      const { pathname } = new URL(link.getAttribute("href") ?? "");
      expect(pathname).not.toBe("/");
    }
  });

  it("draws every mark as hidden inline SVG with no visible text, so the label is the whole name", () => {
    render(<Footer />);
    const list = screen.getByRole("list", { name: "GMS on social media" });
    // WCAG 2.5.3: visible text must be in the accessible name; a mark has none.
    for (const link of within(list).getAllByRole("link")) {
      expect(link.textContent).toBe("");
      expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
        "true"
      );
    }
    // Every social button is the same round size, so they sit in one row.
    for (const link of within(list).getAllByRole("link")) {
      expect(link).toHaveClass("size-11", "rounded-lg");
    }
    const facebook = within(list).getByRole("link", {
      name: "GMS on Facebook",
    });
    const svg = facebook.querySelector("svg");
    expect(svg?.querySelector("path")?.getAttribute("d")).toMatch(PATH_START);
  });

  it("aligns its rows to the page column like the header", () => {
    const { container } = render(<Footer />);
    // All three rows (alerts and emergency, link columns, legal line) sit in a
    // centred max-w-6xl box.
    const rows = [...container.querySelectorAll("footer .mx-auto.max-w-6xl")];
    expect(rows).toHaveLength(3);
  });

  it("links to no unfinished page", () => {
    render(<Footer />);
    const hrefs = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href") ?? "");
    expect(hrefs.filter(isUnfinishedPath)).toEqual([]);
    expect(hrefs).toContain("/weather/satellite");
    expect(screen.getByRole("link", { name: "Climate data" })).toHaveAttribute(
      "href",
      "/climate/historical"
    );
  });

  it("keeps the four link columns and the legal row", () => {
    render(<Footer />);
    for (const name of [
      "Weather",
      "Alerts & marine",
      "Climate & services",
      "About",
    ]) {
      expect(screen.getByRole("navigation", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute(
      "href",
      "/privacy"
    );
  });
});
