import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/visitor-client", () => ({ visitorClient: vi.fn() }));

import Page from "./page";

describe("newsletter preferences without a usable link", () => {
  it("links to where one can sign up again", async () => {
    render(await Page({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole("link", { name: "Go to the newsletter page" })
    ).toHaveAttribute("href", "/climate/newsletter");
  });
});
