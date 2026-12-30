import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mayChangeLogs = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/menu", () => ({
  menuFor: () => Promise.resolve({ requests: false, safety: false }),
}));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({ accessToken: "tok", email: "a@example.com" }),
}));
vi.mock("@/lib/actions", () => ({
  loadLogScreen: () =>
    Promise.resolve({
      kind: "ok",
      organisationName: "Example Airport",
      logs: [],
      logId: null,
      page: null,
    }),
}));
vi.mock("@/lib/log-airports", () => ({ mayChangeLogs }));

import LogPage from "./page";

afterEach(cleanup);

describe("the ops log page", () => {
  it.each([
    [true, "/gaa/log/airports"],
    [false, undefined],
  ])(
    "links to the airports when the role may change them: %s",
    async (may, href) => {
      mayChangeLogs.mockResolvedValue(may);
      render(
        await LogPage({
          params: Promise.resolve({ org: "gaa" }),
          searchParams: Promise.resolve({}),
        })
      );
      const link = screen.queryByRole("link", { name: "Airports of the logs" });
      expect(link?.getAttribute("href")).toBe(href);
    }
  );
});
