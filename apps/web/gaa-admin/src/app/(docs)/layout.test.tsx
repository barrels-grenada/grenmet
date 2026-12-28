import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import DocsLayout from "./layout";

vi.mock("@/lib/admit-staff", () => ({
  admitStaff: (page: () => ReactNode) => page(),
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
