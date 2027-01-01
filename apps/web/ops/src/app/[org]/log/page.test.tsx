import { cleanup, render, screen, within } from "@testing-library/react";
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
      logs: [
        { id: "short", name: "Tower" },
        { id: "long", name: "Operations".repeat(20) },
      ],
      logId: "short",
      page: null,
    }),
}));
vi.mock("@/lib/log-airports", () => ({ mayChangeLogs }));

import LogPage from "./page";

afterEach(cleanup);

describe("the ops log page", () => {
  it("shows one page heading in the main area", async () => {
    render(
      await LogPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    const headings = within(screen.getByRole("main")).getAllByRole("heading", {
      level: 1,
    });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent("Ops log");
  });

  it("allows a picker with a long log name to shrink within the filter row", async () => {
    render(
      await LogPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(
      screen.getByRole("option", { name: "Operations".repeat(20) })
    ).toBeInTheDocument();
    const picker = screen.getByRole("combobox", { name: "Log" });
    expect(picker.closest("label")).toHaveClass("min-w-0", "max-w-full");
    expect(picker).toHaveClass("text-base", "lg:text-sm");
  });

  it("links to preferences for the log being shown", async () => {
    render(
      await LogPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(
      screen.getByRole("link", { name: "What I hear about" })
    ).toHaveAttribute("href", "/gaa/log/following?log=short");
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
      if (link) expect(link).toHaveClass("max-lg:min-h-11");
    }
  );
});
