import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import NotFound from "./not-found";

vi.mock("@/env", () => ({ env: {} }));
vi.mock("@/components/account-control", () => ({
  AccountControl: () => <a href="/auth/start?returnTo=%2F">Sign in</a>,
}));

describe("root not-found page", () => {
  it("is the page's main landmark, the target of the skip link", () => {
    render(<NotFound />);
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main-content");
    expect(main).toContainElement(
      screen.getByRole("heading", { name: "Page not found" })
    );
  });

  it("carries the shared header with the sign-in entry", () => {
    render(<NotFound />);
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument();
  });
});
