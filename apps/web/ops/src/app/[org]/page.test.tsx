import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { WriterField } from "@/components/writer";

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/components/now-view", () => ({ NowView: () => <WriterField /> }));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({ accessToken: "tok", userId: "user-a" }),
}));
vi.mock("@/lib/safety/load", () => ({ hasSafety: () => false }));
vi.mock("@/lib/actions", () => ({ loadFormChoices: vi.fn() }));
vi.mock("@/lib/picture", () => ({ redactForWall: () => ({}) }));
vi.mock("@/lib/load-picture", () => ({
  loadPicture: () =>
    Promise.resolve({ kind: "ok", organisationName: "Airport", picture: {} }),
}));

import NowPage from "./page";

it("names nobody on the wall screen", async () => {
  render(
    await NowPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve({ wall: "1" }),
    })
  );
  expect(document.querySelector('[name="writer"]')).toBeNull();
});

it("tells the forms of the Now view who opened the page", async () => {
  render(
    await NowPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve({}),
    })
  );
  expect(document.querySelector('[name="writer"]')).toHaveValue("user-a");
});
