import { render, screen } from "@testing-library/react";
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
const requireSession = vi.hoisted(() =>
  vi.fn((_returnTo: string) =>
    Promise.resolve({ accessToken: "tok", userId: "user-a" })
  )
);
vi.mock("@/lib/session", () => ({ requireSession }));
const menuFor = vi.hoisted(() =>
  vi.fn(() => Promise.resolve({ requests: false, safety: false }))
);
vi.mock("@/lib/menu", () => ({ menuFor }));
vi.mock("@/lib/actions", () => ({ loadFormChoices: vi.fn() }));
vi.mock("@/lib/picture", () => ({ redactForWall: () => ({}) }));
vi.mock("@/lib/load-picture", () => ({
  loadPicture: () =>
    Promise.resolve({ kind: "ok", organisationName: "Airport", picture: {} }),
}));

import NowPage from "./page";

it("names nobody on the wall screen", async () => {
  menuFor.mockClear();
  render(
    await NowPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve({ wall: "1" }),
    })
  );
  expect(document.querySelector('[name="writer"]')).toBeNull();
  expect(menuFor).not.toHaveBeenCalled();
  // After an unlock it is a wall screen again.
  expect(requireSession).toHaveBeenLastCalledWith("/gaa?wall=1");
});

it("tells the forms of the Now view who opened the page", async () => {
  render(
    await NowPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve({}),
    })
  );
  expect(document.querySelector('[name="writer"]')).toHaveValue("user-a");
  expect(menuFor).toHaveBeenCalledWith("tok", "gaa");
});

it("heads the page with one level 1 heading", async () => {
  render(
    await NowPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve({}),
    })
  );
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Airport, now"
  );
});
