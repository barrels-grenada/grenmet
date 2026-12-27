import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import NotDonePage from "./page";

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "ben@example.com",
    name: "Ben Example",
    userId: "ben",
  })),
}));

async function show(back?: string | string[]) {
  render(await NotDonePage({ searchParams: Promise.resolve({ back }) }));
  return screen.getByRole("link");
}

describe("NotDonePage", () => {
  it("says who is signed in, links back and has no form", async () => {
    expect(await show("/gaa/me/leave/new")).toHaveAttribute(
      "href",
      "/gaa/me/leave/new"
    );
    expect(screen.getAllByText("Ben Example", { exact: false })).toHaveLength(
      2
    );
    expect(document.querySelector("form")).toBeNull();
  });

  it.each([
    undefined,
    ["/gaa", "/gaa"],
    "//evil.example",
    "https://evil.example",
    "/\\evil.example",
    "/gaa?next=1",
  ])("links to the start for %j", async (back) => {
    expect(await show(back)).toHaveAttribute("href", "/");
  });
});
