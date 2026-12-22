import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listMyMemberships: vi.fn(),
  listLogs: vi.fn(),
  listLogEntries: vi.fn(),
  listLogCategories: vi.fn(),
  getSummarySubscription: vi.fn(),
  setSummarySubscription: vi.fn(),
}));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({ get: (name: string) => ({ value: jar.get(name) }) }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("Not found");
  },
  redirect: (path: string) => {
    throw new Error(path);
  },
}));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/session", () => ({
  requireSession: () => Promise.resolve({ accessToken: "tok" }),
  getSession: () => Promise.resolve({ accessToken: "tok" }),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  ...api,
}));

import { POST } from "@/app/api/org/[org]/log/[logId]/summary/route";
import { OpsApiError } from "@/lib/api";
import LogPage from "../page";
import FollowingPage from "./page";

const params = Promise.resolve({ org: "gaa" });
const logs = [
  { id: "olg_1", name: "Tower" },
  { id: "olg_2", name: "Operations" },
];

async function show(log?: string) {
  cleanup();
  render(
    await FollowingPage({ params, searchParams: Promise.resolve({ log }) })
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  jar.clear();
  api.listMyMemberships.mockResolvedValue([
    { status: "active", organisation: { slug: "gaa", id: "org-1" } },
  ]);
  api.listLogs.mockResolvedValue(logs);
  api.getSummarySubscription.mockResolvedValue({ subscribed: false });
  api.listLogCategories.mockResolvedValue({ data: [], following: [] });
});

describe("What I hear about", () => {
  it("subscribes to the daily summary and shows the state", async () => {
    await show("olg_2");
    expect(screen.getByText("You do not get it.")).toBeInTheDocument();
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "Send me the daily summary",
    });
    const form = button.form;
    if (!form) throw new Error("Missing summary form");
    expect(form.method).toBe("post");
    expect(form.getAttribute("action")).toBe("/api/org/gaa/log/olg_2/summary");
    const subscribed = new FormData(form).get("subscribed");
    expect(subscribed).toBe("true");
    api.setSummarySubscription.mockResolvedValue({ subscribed: true });
    const origin = "https://ops.barrels.gd";
    const response = await POST(
      new Request(new URL(form.getAttribute("action") ?? "", origin), {
        method: "POST",
        headers: { origin, host: "ops.barrels.gd" },
        body: new URLSearchParams({ subscribed: String(subscribed) }),
      }),
      { params: Promise.resolve({ org: "gaa", logId: "olg_2" }) }
    );
    expect(api.setSummarySubscription).toHaveBeenCalledWith(
      "tok",
      "org-1",
      "olg_2",
      true
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${origin}/gaa/log/following?log=olg_2`
    );
    jar.set("ops_flash", response.cookies.get("ops_flash")?.value ?? "");
    api.getSummarySubscription.mockResolvedValue({ subscribed: true });
    await show("olg_2");
    expect(screen.getByRole("status")).toHaveTextContent(
      "You will get the daily summary."
    );
    expect(screen.getByText("You get it.")).toBeInTheDocument();
    const stop = screen.getByRole<HTMLButtonElement>("button", {
      name: "Stop the daily summary",
    });
    expect(new FormData(stop.form ?? undefined).get("subscribed")).toBe(
      "false"
    );
  });

  it("shows coverage in tree order with two reads after picking the log", async () => {
    api.listLogCategories.mockResolvedValue({
      data: [
        { id: "t", name: "Terminal", parent_id: null },
        { id: "r", name: "Runway", parent_id: "a" },
        { id: "a", name: "Airside", parent_id: null },
        { id: "l", name: "Lights", parent_id: "r" },
        { id: "p", name: "Apron", parent_id: "a" },
      ],
      following: ["a", "p"],
    });
    await show("olg_2");
    expect(screen.getByRole("combobox", { name: "Log" })).toHaveValue("olg_2");
    expect(
      screen
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label"))
        .filter(Boolean)
    ).toEqual([
      "Stop following Airside",
      "Stop following Apron",
      "Follow Runway",
      "Follow Lights",
      "Follow Terminal",
    ]);
    expect(screen.getAllByText("Covered by Airside")).toHaveLength(2);
    const follow = screen.getByRole<HTMLButtonElement>("button", {
      name: "Follow Runway",
    });
    expect(follow.form).toHaveAttribute(
      "action",
      "/api/org/gaa/log/categories/r/follow?log=olg_2"
    );
    expect(new FormData(follow.form ?? undefined).get("following")).toBe(
      "true"
    );
    const stop = screen.getByRole<HTMLButtonElement>("button", {
      name: "Stop following Airside",
    });
    expect(new FormData(stop.form ?? undefined).get("following")).toBe("false");
    expect(api.listLogs).toHaveBeenCalledTimes(1);
    for (const read of [api.getSummarySubscription, api.listLogCategories]) {
      expect(read).toHaveBeenCalledExactlyOnceWith("tok", "org-1", "olg_2");
    }
  });

  it("falls back to the first open log and explains an empty list", async () => {
    api.listLogs.mockResolvedValue([
      { id: "old", archived_at: "2026-01-01" },
      logs[0],
    ]);
    await show("unknown");
    expect(api.listLogCategories).toHaveBeenCalledWith("tok", "org-1", "olg_1");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(
      screen.getByText("This log has no categories yet.")
    ).toBeInTheDocument();
  });

  it("links from the log page and back with the chosen log", async () => {
    api.listLogEntries.mockResolvedValue({ data: [] });
    render(
      await LogPage({ params, searchParams: Promise.resolve({ log: "olg_2" }) })
    );
    expect(
      screen.getByRole("link", { name: "What I hear about" })
    ).toHaveAttribute("href", "/gaa/log/following?log=olg_2");
    await show("olg_2");
    expect(
      screen.getByRole("link", { name: "Back to the log" })
    ).toHaveAttribute("href", "/gaa/log?log=olg_2");
  });

  it("sends an expired session to sign-in and keeps the log", async () => {
    api.getSummarySubscription.mockRejectedValue(new OpsApiError(401));
    await expect(show("olg_2")).rejects.toThrow(
      "/signin?returnTo=%2Fgaa%2Flog%2Ffollowing%3Flog%3Dolg_2"
    );
  });

  it("explains a role refusal without showing the controls", async () => {
    api.listLogCategories.mockRejectedValue(new OpsApiError(403));
    await show();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "your role does not include it"
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("treats a missing log as not found", async () => {
    api.listLogCategories.mockRejectedValue(new OpsApiError(404));
    await expect(show()).rejects.toThrow("Not found");
  });

  it("shows a refused post even when the log can still be read", async () => {
    jar.set("ops_flash", "forbidden.subscribe");
    await show();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your role does not allow this."
    );
    jar.set("ops_flash", "not-found.follow");
    await expect(show()).rejects.toThrow("Not found");
  });
});
