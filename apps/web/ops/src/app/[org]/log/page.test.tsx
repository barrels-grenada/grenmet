import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mayChangeLogs = vi.hoisted(() => vi.fn());
const shown = vi.hoisted(() => ({ page: null as unknown }));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/safety/load", () => ({ hasSafety: () => false }));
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
      page: shown.page,
      categories: { k1: "Fuel" },
    }),
}));
vi.mock("@/lib/log-airports", () => ({ mayChangeLogs }));

import LogPage from "./page";

afterEach(cleanup);

describe("the ops log page", () => {
  it("shows the category of each entry, and says when its name is not known", async () => {
    mayChangeLogs.mockResolvedValue(false);
    const entry = (id: string, category_id: string | null) => ({
      author_name: `Author ${id}`,
      category_id,
      comment_count: 0,
      id,
      occurred_at: "2026-12-24T10:00:00Z",
      text: id,
    });
    shown.page = {
      data: [entry("a", "k1"), entry("b", "gone"), entry("c", null)],
      next_cursor: null,
    };
    render(
      await LogPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    shown.page = null;
    for (const words of [
      "Author a, Fuel",
      "Author b, category not known just now",
      "Author c",
    ]) {
      expect(screen.getByText(words)).toBeVisible();
    }
  });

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
