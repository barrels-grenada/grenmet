import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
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
vi.mock("@/lib/menu", () => ({
  menuFor: () => Promise.resolve({ requests: false, safety: false }),
}));
vi.mock("@/lib/session", () => ({
  requireSession: () => Promise.resolve({ userId: "user-a" }),
}));
vi.mock("@/lib/handover", () => ({
  HANDOVER_CONFLICTS: { create: "Taken." },
  loadHandoverList: (_token: string, _org: string, log?: string) =>
    Promise.resolve({
      kind: "ok",
      organisationName: "Example Airport",
      logs: [
        { id: "olg_1", name: "Operations", archived: false },
        { id: "olg_2", name: "Maintenance", archived: false },
      ],
      logId: log ?? "olg_1",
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

async function shownNote(
  about: string,
  flash = "conflict.entry",
  reason = "This log is archived"
) {
  cleanup();
  jar.clear();
  if (flash) {
    const lost = flash === "signed-out.post";
    jar.set(lost ? "ops_lost.gaa.log.handovers" : "ops_flash", flash);
  }
  for (const [name, value] of draftCookies({
    about,
    by: "user-a",
    fields: { note: "Kept note" },
    reason,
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
  it("shows one page heading even when there are no handovers", async () => {
    await shownNote("olg_1", "");
    const main = within(screen.getByRole("main"));
    const headings = main.getAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent("Shift handover");
    expect(
      main.getByRole("heading", { level: 2, name: "Hand over Operations" })
    ).toBeVisible();
    expect(main.getByText("No handovers yet.")).toBeVisible();
  });

  it("fills the form from this log's refused post", async () => {
    expect(await shownNote("olg_1")).toBe("Kept note");
    expect(screen.getByRole("textbox", { name: NOTE_LABEL })).toHaveClass(
      "min-h-11",
      "text-base",
      "lg:text-sm"
    );
    expect(
      document.querySelector('form[method="post"] [name="writer"]')
    ).toHaveValue("user-a");
    expect(screen.getByRole("alert").textContent).toContain(
      "Not handed over. This log is archived"
    );
  });

  it("keeps the fields but says it once, not after a reload", async () => {
    expect(await shownNote("olg_1", "")).toBe("Kept note");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the lost post notice even when a draft has a reason", async () => {
    expect(await shownNote("olg_1", "signed-out.post")).toBe("Kept note");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your session ended. This was not saved. Please enter it again."
    );
  });

  it.each([
    ["other-person", "Somebody else signed in"],
    ["out-of-date", "The page was out of date"],
    ["too-large", "That was too long to send"],
  ])("says %s and leaves an older draft out", async (code, words) => {
    expect(await shownNote("olg_1", `${code}.entry`)).toBe("");
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(screen.queryByText(NOT_HANDED_OVER)).toBeNull();
  });

  it("returns to the draft's log after sign-in", async () => {
    const note = await shownNote(
      "olg_2",
      "signed-out.post",
      "Your session ended. Sign in again."
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "Hand over Maintenance" })
    ).toBeVisible();
    expect(note).toBe("Kept note");
  });

  it("ignores a draft for a different log", async () => {
    expect(await shownNote("olg_2")).toBe("");
    expect(screen.queryByText(NOT_HANDED_OVER)).toBeNull();
  });
});
