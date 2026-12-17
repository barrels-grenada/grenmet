// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/auth-shell", () => ({
  AuthHeading: ({
    children,
    title,
  }: {
    children: React.ReactNode;
    title: string;
  }) => (
    <div>
      <h1>{title}</h1>
      <p>{children}</p>
    </div>
  ),
  AuthShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));

import NewsletterDonePage from "./page";

afterEach(cleanup);

describe("the subscribed page", () => {
  it("offers the ordinary front door with the address filled in", async () => {
    render(
      await NewsletterDonePage({
        searchParams: Promise.resolve({ email: "a@example.com" }),
      })
    );
    expect(
      screen.getByRole("heading", { name: "You're subscribed" })
    ).toBeTruthy();
    const form = document.querySelector("form") as HTMLFormElement;
    expect(form.getAttribute("action")).toBe("/code");
    expect(
      (form.querySelector("input[name=email]") as HTMLInputElement).value
    ).toBe("a@example.com");
  });
});
