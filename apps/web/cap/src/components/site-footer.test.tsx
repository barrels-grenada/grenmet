// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AboutPage from "@/app/(public)/about/page";
import RouteError from "@/app/(public)/error";
import { SiteFooter } from "./site-footer";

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

describe("cap SiteFooter", () => {
  it("leaves the support address to the about and error pages", () => {
    render(<SiteFooter />);
    expect(screen.queryByText("support@barrels.gd")).toBeNull();
    expect(
      screen.getByRole("link", { name: "About and terms" })
    ).toHaveAttribute("href", "/about");
    for (const page of [
      <AboutPage key="about" />,
      <RouteError error={new Error("x")} key="error" retry={() => undefined} />,
    ]) {
      const { unmount } = render(page);
      expect(
        screen.getByRole("link", { name: "support@barrels.gd" })
      ).toHaveAttribute("href", "mailto:support@barrels.gd");
      unmount();
    }
  });
});
