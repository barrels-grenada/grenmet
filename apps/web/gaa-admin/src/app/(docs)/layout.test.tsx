import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import DocsLayout from "./layout";

vi.mock("@/lib/admit-staff", () => ({
  admitStaff: (page: (staff: object) => ReactNode) =>
    page({ user: { email: "ada@example.com", full_name: "Ada", id: "a1" } }),
}));
const watch = vi.hoisted(() => vi.fn(() => null));
vi.mock("@barrelsgd/admin-kit/components/sign-in-watch", () => ({
  SignInWatch: watch,
}));
vi.mock("@/lib/docs/chapters", () => ({ docsCollections: () => [] }));
vi.mock("@/lib/docs/search-index", () => ({ docsSearchIndex: () => [] }));
vi.mock("@/components/docs/docs-shell", () => ({
  DocsShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/account-changed/per-account", () => ({
  PerAccount: ({ children }: { children: ReactNode }) => (
    <section aria-label="per account">{children}</section>
  ),
}));

it("keeps the documentation with the person who opened the tab", async () => {
  render(await DocsLayout({ children: <p>Chapter</p> }));
  expect(screen.getByLabelText("per account")).toHaveTextContent("Chapter");
});

it("watches the sign-in of that person, whose name the cover shows", async () => {
  render(await DocsLayout({ children: <p>Chapter</p> }));
  expect(watch).toHaveBeenCalledWith(
    {
      account: "a1",
      name: "Ada",
      signOut: { action: "/auth/logout", fields: { account: "a1" } },
    },
    undefined
  );
});
