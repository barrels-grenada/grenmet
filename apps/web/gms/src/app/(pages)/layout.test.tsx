import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import PagesLayout from "./layout";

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
