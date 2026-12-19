import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import PublicHeaderLayout from "./public-header-layout";

vi.mock("@/env", () => ({ env: {} }));
vi.mock("@/components/account-control", () => ({
  AccountControl: () => <a href="/auth/start?returnTo=%2F">Sign in</a>,
}));

const ROUTES = ["signin", "checkout", "reminders", "waitlist"];
const STUDIO_LAYOUT = "studio/layout.tsx";

describe("public header layout", () => {
  it("puts the shared header above the page", () => {
    const { container } = render(
      <PublicHeaderLayout>
        <main>Page</main>
      </PublicHeaderLayout>
    );
    expect(container.firstElementChild).toBe(screen.getByRole("banner"));
    expect(container.lastElementChild).toBe(screen.getByRole("main"));
    expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument();
  });

  it.each(ROUTES)("is the layout of /%s", (route) => {
    const source = readFileSync(
      join(import.meta.dirname, "../app", route, "layout.tsx"),
      "utf8"
    );
    expect(source).toContain("public-header-layout");
  });

  it("is not used by the studio", () => {
    const source = readFileSync(
      join(import.meta.dirname, "../app", STUDIO_LAYOUT),
      "utf8"
    );
    expect(source).not.toContain("public-header-layout");
    expect(source).not.toContain("bookings-header");
  });
});
