import { StaffNav } from "@barrelsgd/gms/components/staff-nav";
import { SidebarProvider } from "@barrelsgd/ui/components/ui/sidebar";
import { render, screen } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";
import { NAV_GROUPS } from "./nav-items";

vi.mock("next/navigation", () => ({ usePathname: () => "/meteogram" }));

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    addEventListener: () => undefined,
    addListener: () => undefined,
    dispatchEvent: () => false,
    matches: false,
    media: query,
    onchange: null,
    removeEventListener: () => undefined,
    removeListener: () => undefined,
  })) as typeof window.matchMedia;
});

it("renders every page as a link and marks only the current one", () => {
  render(
    <SidebarProvider>
      <StaffNav groups={NAV_GROUPS} label="GMS Dashboard" />
    </SidebarProvider>
  );
  expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute(
    "href",
    "/"
  );
  expect(screen.getByRole("link", { name: "Access" })).toHaveAttribute(
    "href",
    "/access"
  );
  const current = screen.getByRole("link", { current: "page" });
  expect(current).toHaveTextContent("Meteogram");
});
