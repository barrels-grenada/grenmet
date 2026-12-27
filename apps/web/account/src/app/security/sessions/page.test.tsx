import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("@/components/account-page", () => ({
  AccountPage: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("@/lib/session", () => ({
  requireSessionDetails: vi.fn(async () => ({
    session: { id: "session" },
    user: { id: "ann" },
  })),
}));
vi.mock("../actions", () => ({
  loadSecurity: vi.fn(async () => ({ sessions: [] })),
}));
vi.mock("./sessions-list", () => ({ SessionsList: () => null }));

import SessionsPage from "./page";

it("signs out every device of the person this page was drawn for", async () => {
  render(await SessionsPage());
  const form = screen
    .getByRole("button", { name: "Sign out every device, including this one" })
    .closest("form");
  expect(form).toHaveAttribute("action", "/auth/logout-all");
  expect(form).toHaveFormValues({ account: "ann" });
});
