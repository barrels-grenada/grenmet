import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import PagesLayout from "./layout";
import Loading from "./loading";

vi.mock("@/components/site-breadcrumbs", () => ({
  SiteBreadcrumbs: () => null,
}));
vi.mock("@/components/page-transition", () => ({
  PageTransition: ({ children }: { children: React.ReactNode }) => children,
}));

it("is at least one screen tall so the footer never jumps into view", () => {
  render(
    <PagesLayout>
      <p>A short page</p>
    </PagesLayout>
  );
  expect(screen.getByText("A short page").parentElement).toHaveClass(
    "min-h-svh"
  );
});

it("keeps the links of the section away while the loading screen shows", () => {
  render(
    <PagesLayout>
      <Loading />
    </PagesLayout>
  );
  const loading = screen.getByRole("status", { name: "Loading" });
  expect(loading).toHaveAttribute("data-page-loading");
  expect(loading.parentElement).toHaveClass(
    "has-data-page-loading:[&>nav:last-child]:hidden"
  );
});
