import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { api, listLogs, membershipFor, session } = vi.hoisted(() => ({
  api: vi.fn(),
  listLogs: vi.fn(),
  membershipFor: vi.fn(),
  session: { accessToken: "tok", userId: "user-a" },
}));
const jar = vi.hoisted(() => new Map<string, { value: string }>());
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(jar) }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/menu", () => ({ menuFor: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve(session),
  requireSession: () => Promise.resolve(session),
}));
vi.mock("@/lib/actions", async (original) => ({
  ...(await original<typeof import("@/lib/actions")>()),
  membershipFor,
}));
vi.mock("@/lib/api", async (original) => {
  const actual = await original<typeof import("@/lib/api")>();
  const orgRequest: typeof actual.orgRequest = async (
    token,
    org,
    schema,
    run
  ) => {
    const client = createFetch({
      baseURL: "https://api.test",
      transport: async ({ method, url, body }) =>
        Response.json(
          await api({
            org,
            token,
            method,
            path: new URL(url).pathname,
            body: body === undefined ? undefined : JSON.parse(String(body)),
          })
        ),
    });
    return schema.parse(await run(client));
  };
  return { ...actual, listLogs, orgRequest };
});

import { createFetch } from "@barrelsgd/api-client";
import { POST as follow } from "@/app/api/org/[org]/log/[logId]/categories/[categoryId]/follow/route";
import { POST as summary } from "@/app/api/org/[org]/log/[logId]/summary/route";
import { ReportFrame } from "@/components/report-frame";
import FollowingPage from "./page";

const origin = "https://ops.barrels.gd";
const base = "/api/v1/opslog/org";
const params = { org: "gaa", logId: "olg_2" };
const category = (id: string, name: string, parent_id: string | null) => ({
  id,
  name,
  log_id: "olg_2",
  parent_id,
  depth: parent_id ? 1 : 0,
  archived_at: null,
  created_at: "2026-12-20T14:00:00Z",
});

async function show(log = "olg_2") {
  cleanup();
  const page = await FollowingPage({
    params: Promise.resolve(params),
    searchParams: Promise.resolve({ log }),
  });
  render(await ReportFrame(page.props as Parameters<typeof ReportFrame>[0]));
}

function formFor(name: string) {
  const form = screen.getByRole<HTMLButtonElement>("button", { name }).form;
  if (!form) throw new Error(`No form for ${name}`);
  return form;
}

function post(form: HTMLFormElement, writer = session.userId) {
  const body = new URLSearchParams();
  for (const [name, value] of new FormData(form)) body.set(name, String(value));
  expect(body.get("writer")).toBe(session.userId);
  body.set("writer", writer);
  return new Request(new URL(form.getAttribute("action") ?? "", origin), {
    body,
    headers: { host: "ops.barrels.gd", origin },
    method: "POST",
  });
}

let subscribed = false;

beforeEach(() => {
  vi.clearAllMocks();
  jar.clear();
  subscribed = false;
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Airport" },
  });
  listLogs.mockResolvedValue([
    { id: "old", name: "Old log", archived_at: "2026-12-19T14:00:00Z" },
    { id: "olg_1", name: "Tower" },
    { id: "olg_2", name: "Operations" },
  ]);
  api.mockImplementation(({ path, body }) => {
    if (path.endsWith("/categories")) {
      return {
        data: [
          category("cat_1", "Airfield", null),
          category("cat_2", "Apron", "cat_1"),
          category("cat_3", "Terminal", "archived"),
        ],
        following: ["cat_1"],
      };
    }
    if (path.endsWith("/summary-subscription")) {
      if (body) subscribed = body.subscribed;
      return { subscribed };
    }
    return body;
  });
});

afterEach(cleanup);

describe("What I hear about", () => {
  it("shows the selected log and saves its daily summary choice", async () => {
    await show();
    expect(screen.getByRole("combobox", { name: "Log" })).toHaveValue("olg_2");
    expect(screen.queryByRole("option", { name: "Old log" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Back to the ops log" })
    ).toHaveAttribute("href", "/gaa/log?log=olg_2");
    expect(api).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        path: `${base}/logs/olg_2/summary-subscription`,
      })
    );
    expect(screen.getByText("Daily summary is off.")).toBeInTheDocument();
    const response = await summary(post(formFor("Send me the daily summary")), {
      params: Promise.resolve(params),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${origin}/gaa/log/following?log=olg_2`
    );
    expect(response.cookies.get("ops_flash")).toMatchObject({
      path: "/gaa/log/following",
      value: "ok.log-summary",
    });
    expect(api).toHaveBeenLastCalledWith({
      method: "PUT",
      path: `${base}/logs/olg_2/summary-subscription`,
      body: { subscribed: true },
      org: "org_1",
      token: "tok",
    });
    jar.set("ops_flash", { value: "ok.log-summary" });
    await show();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Daily summary choice saved."
    );
    expect(
      new FormData(formFor("Stop the daily summary")).get("subscribed")
    ).toBe("false");
  });

  it("shows inherited categories and sends an explicit follow or stop choice", async () => {
    await show();
    expect(screen.getByText("Covered by Airfield")).toBeInTheDocument();
    expect(formFor("Follow Terminal")).toBeInTheDocument();
    expect(new FormData(formFor("Follow Apron")).get("following")).toBe("true");
    const response = await follow(post(formFor("Stop following Airfield")), {
      params: Promise.resolve({ ...params, categoryId: "cat_1" }),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `${origin}/gaa/log/following?log=olg_2`
    );
    expect(response.cookies.get("ops_flash")?.value).toBe("ok.log-follow");
    expect(api).toHaveBeenLastCalledWith({
      method: "PUT",
      path: `${base}/categories/cat_1/follow`,
      body: { following: false },
      org: "org_1",
      token: "tok",
    });
  });

  it("leaves the preference alone after a different account signs in", async () => {
    await show();
    api.mockClear();
    const response = await summary(
      post(formFor("Send me the daily summary"), "user-b"),
      { params: Promise.resolve(params) }
    );
    expect(response.cookies.get("ops_flash")?.value).toBe(
      "other-person.log-summary"
    );
    expect(api).not.toHaveBeenCalled();
  });
});
