import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/org/[org]/log/route";
import { stubFastApi } from "@/test/plain-post";

const session = { accessToken: "tok", email: "a@example.com", userId: "u-me" };
const loadLogScreen = vi.hoisted(() => vi.fn());
const jar = vi.hoisted(() => new Map<string, { value: string }>());
vi.mock("next/headers", () => ({
  cookies: async () => jar,
  headers: async () => new Headers(),
}));
const mayChangeLogs = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/menu", () => ({
  menuFor: () => Promise.resolve({ requests: false, safety: false }),
}));
vi.mock("@/lib/session", () => ({
  getSession: async () => session,
  requireSession: async () => session,
}));
vi.mock("@/lib/actions", async (original) => ({
  ...(await original<typeof import("@/lib/actions")>()),
  loadLogScreen,
}));
vi.mock("@/lib/log-airports", async (original) => ({
  ...(await original<typeof import("@/lib/log-airports")>()),
  mayChangeLogs,
}));

import LogPage from "./page";

beforeEach(() => {
  jar.clear();
  mayChangeLogs.mockResolvedValue(false);
  loadLogScreen.mockResolvedValue({
    kind: "ok",
    organisationName: "Example Airport",
    logs: [
      { id: "short", name: "Tower" },
      { id: "long", name: "Operations".repeat(20) },
    ],
    logId: "short",
    page: null,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const params = Promise.resolve({ org: "gaa" });
const origin = "https://ops.barrels.gd";
const log = {
  id: "olg_first",
  name: "First watch",
  description: null,
  edit_rule: "open",
  edit_window_minutes: null,
  automatic_entries: true,
  archived_at: null,
  created_at: "2026-12-31T12:00:00Z",
  updated_at: "2026-12-31T12:00:00Z",
};

async function showStart() {
  loadLogScreen.mockResolvedValue({
    kind: "ok",
    organisationName: "Example Airport",
    logs: [],
    logId: null,
    page: null,
  });
  mayChangeLogs.mockResolvedValue(true);
  return render(await LogPage({ params, searchParams: Promise.resolve({}) }));
}

function submitRendered(name: string, mode: "scripted" | "plain") {
  fireEvent.change(screen.getByRole("textbox", { name: "Log name" }), {
    target: { value: name },
  });
  const form = screen
    .getByRole("button", { name: "Start log" })
    .closest("form");
  if (!form) throw new Error("The start button must be in a form");
  const fields = Object.fromEntries(new FormData(form));
  const headers = new Headers({ host: "ops.barrels.gd", origin });
  if (mode === "scripted") headers.set("content-type", "application/json");
  return POST(
    new Request(new URL(form.getAttribute("action") ?? "", origin), {
      method: form.method,
      headers,
      body:
        mode === "scripted"
          ? JSON.stringify(fields)
          : new URLSearchParams(fields as Record<string, string>),
    }),
    { params }
  );
}

describe("starting the first ops log", () => {
  it.each(["plain", "scripted"] as const)(
    "starts a log from the rendered fields (%s)",
    async (mode) => {
      const writes = stubFastApi(() => Response.json(log, { status: 201 }), {
        data: [],
        can_manage: true,
      });
      await showStart();
      const response = await submitRendered("First watch", mode);
      expect(writes).toHaveLength(1);
      if (mode === "scripted") {
        expect(response.status).toBe(201);
        expect(await response.json()).toMatchObject({
          to: "/gaa/log?log=olg_first",
        });
      } else {
        expect(response.status).toBe(303);
        expect(response.headers.get("location")).toBe(
          `${origin}/gaa/log?log=olg_first`
        );
      }
    }
  );

  it.each([
    ["", "Enter a log name.", []],
    ["   ", "Enter a log name.", []],
    ["x".repeat(81), "Use 80 characters or fewer for the log name.", []],
    [
      "first watch",
      "An archived log already has this name. Choose another name.",
      [{ ...log, archived_at: log.created_at }],
    ],
  ] as const)(
    "gives the reason for a refused name in both modes (%j)",
    async (name, message, logs) => {
      const writes = stubFastApi(undefined, { data: logs, can_manage: true });
      await showStart();
      const scripted = await submitRendered(name, "scripted");
      expect(await scripted.json()).toMatchObject({ message });
      const plain = await submitRendered(name, "plain");
      expect(plain.status).toBe(303);
      expect(writes).toHaveLength(0);
      for (const cookie of plain.cookies.getAll()) jar.set(cookie.name, cookie);
      cleanup();

      await showStart();
      expect(screen.getByRole("alert")).toHaveTextContent(message);
      expect(screen.getByRole("textbox", { name: "Log name" })).toHaveValue(
        name
      );

      // The proxy spends the flash; the handover-style signed draft survives it.
      jar.delete("ops_log_flash");
      cleanup();
      await showStart();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByRole("textbox", { name: "Log name" })).toHaveValue(
        name
      );
    }
  );

  it("shows the open-log outcome on the destination page", async () => {
    stubFastApi(undefined, { data: [log], can_manage: true });
    await showStart();
    const response = await submitRendered("Different watch", "plain");
    for (const cookie of response.cookies.getAll())
      jar.set(cookie.name, cookie);
    cleanup();
    loadLogScreen.mockResolvedValue({
      kind: "ok",
      organisationName: "Example Airport",
      logs: [log],
      logId: log.id,
      page: null,
    });
    render(
      await LogPage({ params, searchParams: Promise.resolve({ log: log.id }) })
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Somebody has just started a log. This is the open log."
    );
    expect(screen.queryByRole("textbox", { name: "Log name" })).toBeNull();
  });

  it.each([true, false])(
    "offers the plain form only with permission (%s)",
    async (allowed) => {
      loadLogScreen.mockResolvedValue({
        kind: "ok",
        organisationName: "Example Airport",
        logs: [],
        logId: null,
        page: null,
      });
      mayChangeLogs.mockResolvedValue(allowed);
      const page = await LogPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({}),
      });
      const { container } = render(page);
      if (allowed) {
        const form = screen
          .getByRole("button", { name: "Start log" })
          .closest("form");
        expect(form).toHaveAttribute("method", "post");
        expect(form).toHaveAttribute("action", "/api/org/gaa/log");
        expect(
          screen.getByRole("textbox", { name: "Log name" })
        ).toBeRequired();
        expect(container.querySelector('[name="organisation_id"]')).toBeNull();
      } else {
        expect(screen.queryByRole("button", { name: "Start log" })).toBeNull();
        expect(
          screen.getByText("There is no ops log yet. Ask an administrator.")
        ).toBeVisible();
      }
    }
  );
});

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
