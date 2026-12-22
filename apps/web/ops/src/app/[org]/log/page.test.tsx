import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listMyMemberships: vi.fn(),
  listLogs: vi.fn(),
  listLogEntries: vi.fn(),
}));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({ get: (name: string) => ({ value: jar.get(name) }) }),
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  ...api,
}));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/session", () => ({
  requireSession: () => Promise.resolve({ accessToken: "tok", userId: "u1" }),
}));

import { OpsApiError } from "@/lib/api";
import LogPage from "./page";

beforeEach(() => {
  vi.resetAllMocks();
  jar.clear();
  api.listLogs.mockResolvedValue([]);
});

async function show(role: string, searchParams = {}) {
  api.listMyMemberships.mockResolvedValue([
    { role, status: "active", organisation: { id: "org-1", slug: "gaa" } },
  ]);
  render(
    await LogPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve(searchParams),
    })
  );
}

describe("starting a log", () => {
  it.each([
    [
      "This organisation is not entitled to this app",
      "The ops log is not switched on for this organisation.",
    ],
    [
      "Your roles in this organisation do not allow this",
      "Your role does not include the ops log. Ask an administrator for access.",
    ],
    [
      "Unknown refusal",
      "The ops log is not switched on for this organisation, or your role does not include it.",
    ],
  ])("explains a 403 (%s)", async (detail, text) => {
    api.listLogs.mockRejectedValue(new OpsApiError(403, detail));
    await show("admin");
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(screen.queryByLabelText("Log name")).toBeNull();
  });

  it.each(["admin", "owner"])("offers the first log to an %s", async (role) => {
    await show(role);
    expect(screen.getByText("There is no open ops log.")).toBeVisible();
    const form = screen.getByRole("form", { name: "Start a log" });
    expect(form).toHaveAttribute("action", "/api/org/gaa/log");
    expect(form).toHaveAttribute("method", "post");
    expect(screen.getByLabelText("Log name")).toBeRequired();
    const options = screen.getAllByRole<HTMLOptionElement>("option");
    expect(options.map((o) => o.value)).toEqual(["open", "append_only"]);
    expect(screen.queryByLabelText("Day")).toBeNull();
  });

  it("tells a reader whom to ask when only archived logs exist", async () => {
    api.listLogs.mockResolvedValue([{ archived_at: "2026-01-01T00:00:00Z" }]);
    await show("member");
    expect(screen.getByText("There is no open ops log.")).toBeVisible();
    expect(
      screen.getByText("Ask a log supervisor or an administrator to start one.")
    ).toBeVisible();
    expect(screen.queryByLabelText("Log name")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Log supervisors can start a log here" })
    ).toHaveAttribute("href", "/gaa/log?start=1");
  });

  it("lets a manager start another log alongside the current one", async () => {
    api.listLogs.mockResolvedValue([
      { id: "olg_1", name: "Duty" },
      { id: "olg_2", name: "Tower" },
    ]);
    api.listLogEntries.mockResolvedValue({ data: [] });
    jar.set("ops_flash", "ok.log");
    await show("admin", { log: "olg_2" });
    expect(screen.getByRole("status")).toHaveTextContent("Log started.");
    expect(screen.getByLabelText("Log")).toHaveValue("olg_2");
    expect(screen.getByLabelText("Day")).toBeVisible();
    expect(screen.getByText("Start another log")).toBeVisible();
    expect(screen.getByLabelText("Log name")).toBeInTheDocument();
  });

  it("lets a delegated supervisor reach the form as a member", async () => {
    await show("member", { start: "1" });
    expect(screen.getByLabelText("Log name")).toBeVisible();
  });

  it("explains a duplicate name beside the form", async () => {
    jar.set("ops_flash", "conflict.log");
    await show("admin", { start: "1" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A log already has that name. Choose another name."
    );
    expect(screen.getByLabelText("Log name")).toBeVisible();
  });
});
