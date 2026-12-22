import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = jar.get(name);
        return value === undefined ? undefined : { name, value };
      },
    }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/session", () => ({
  requireSession: () => Promise.resolve({ userId: "user-a" }),
}));
vi.mock("@/lib/handover", () => ({
  HANDOVER_CONFLICTS: { create: "Taken." },
  loadHandoverList: () =>
    Promise.resolve({
      kind: "ok",
      organisationName: "Example Airport",
      logs: [{ id: "olg_1", name: "Operations", archived: false }],
      logId: "olg_1",
      handovers: [],
      page: 1,
      hasMore: false,
      nextFrom: null,
    }),
}));

import { draftCookies } from "@/lib/draft";
import HandoverListPage from "./page";

const NOT_HANDED_OVER = /Not handed over/u;
const NOTE_LABEL = /Note for the next shift/u;

async function shownNote(about: string, flash = "conflict.entry") {
  cleanup();
  jar.clear();
  if (flash) jar.set("ops_flash", flash);
  for (const [name, value] of draftCookies({
    about,
    by: "user-a",
    fields: { note: "Kept note" },
    reason: "This log is archived",
  })) {
    jar.set(name, value);
  }
  render(
    await HandoverListPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve({}),
    })
  );
  return screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: NOTE_LABEL,
  }).value;
}

describe("the handover list page", () => {
  it("fills the form from this log's refused post", async () => {
    expect(await shownNote("olg_1")).toBe("Kept note");
    expect(screen.getByRole("alert").textContent).toContain(
      "Not handed over. This log is archived"
    );
  });

  it("keeps the fields but says it once, not after a reload", async () => {
    expect(await shownNote("olg_1", "")).toBe("Kept note");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores a draft for a different log", async () => {
    expect(await shownNote("olg_2")).toBe("");
    expect(screen.queryByText(NOT_HANDED_OVER)).toBeNull();
  });
});
