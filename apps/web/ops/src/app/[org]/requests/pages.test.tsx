import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detail, line, OFFICER, summary } from "@/test/request-fixtures";

const loads = vi.hoisted(() => ({ loadInbox: vi.fn(), loadRequest: vi.fn() }));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/safety/load", () => ({ hasSafety: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({
      accessToken: "tok",
      email: "a@example.com",
      userId: "11111111-1111-4111-8111-111111111111",
    }),
}));
vi.mock("@/lib/requests/load", () => ({ ...loads, REQUESTS_ON_PAGE: 25 }));

import { ReportFrame } from "@/components/report-frame";
import RequestPage from "./[id]/page";
import RequestsPage from "./page";

const JANE = /REQ-7K4Q-X9MD-3HTP, Jane Reader/u;
const REMOVED = /contact details and answers were removed/u;
const NOT_ON = /or public requests is not switched on/u;
const FILTERED = /No request here is "Done" with this filter/u;

/** `ReportFrame` is async, which the test renderer cannot wait for. */
async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}

const ok = (data: unknown) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data,
});
const org = "gaa";
const list = (asked: Record<string, string> = {}) =>
  show(
    RequestsPage({
      params: Promise.resolve({ org }),
      searchParams: Promise.resolve(asked),
    })
  );
const one = () =>
  show(RequestPage({ params: Promise.resolve({ org, id: summary().id }) }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("the inbox", () => {
  it("opens on what is new and says what nobody has yet", async () => {
    loads.loadInbox.mockResolvedValue(ok({ count: 1, data: [summary()] }));
    await list();
    expect(loads.loadInbox).toHaveBeenCalledWith("tok", "gaa", {
      kind: undefined,
      mine: false,
      page: 1,
      state: "new",
    });
    expect(screen.getByText(JANE)).toBeVisible();
    expect(screen.getByText("Nobody has it yet")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "New", current: "page" })
    ).toBeVisible();
  });

  it("keeps the filters on the way to the next page and drops unknown ones", async () => {
    loads.loadInbox.mockResolvedValue(
      ok({ count: 60, data: [summary({ assignee_user_id: OFFICER })] })
    );
    await list({ kind: "filming", mine: "1", page: "2", state: "done" });
    expect(screen.getByRole("link", { name: "Older" })).toHaveAttribute(
      "href",
      "?state=done&kind=filming&mine=1&page=3"
    );
    expect(screen.getByRole("link", { name: "Newer" })).toHaveAttribute(
      "href",
      "?state=done&kind=filming&mine=1"
    );
    expect(screen.getByText("a colleague without a name")).toBeVisible();
    cleanup();
    await list({ kind: "toString", page: "-1", state: "x" });
    expect(loads.loadInbox).toHaveBeenLastCalledWith("tok", "gaa", {
      kind: undefined,
      mine: false,
      page: 1,
      state: "new",
    });
  });

  it("says when nothing is there, and when it may not be read", async () => {
    loads.loadInbox.mockResolvedValue(ok({ count: 0, data: [] }));
    await list({ mine: "1", state: "done" });
    expect(screen.getByText(FILTERED)).toBeVisible();
    cleanup();
    loads.loadInbox.mockResolvedValue({ kind: "no-access" });
    await list();
    expect(screen.getByRole("alert")).toHaveTextContent(NOT_ON);
  });
});

describe("one request", () => {
  it("shows the answers, the sender and what became of each mail", async () => {
    loads.loadRequest.mockResolvedValue(
      ok(
        detail({
          assignee_user_id: OFFICER,
          assignee_name: "Ada Example",
          team: "Terminal desk",
          history: [
            line(),
            line({
              action: "waiting",
              actor_user_id: OFFICER,
              actor_name: "Ada Example",
              text: "What colour is the tag?",
              sent_to_sender: true,
              mail: "not_sent",
            }),
          ],
        })
      )
    );
    await one();
    expect(
      screen.getByRole("heading", { level: 1, name: "Lost property" })
    ).toBeVisible();
    expect(screen.getByText("Blue backpack")).toBeVisible();
    expect(screen.getByText("jane@example.com")).toBeVisible();
    expect(
      screen.getByText("Assigned to Ada Example, team Terminal desk")
    ).toBeVisible();
    expect(screen.getByText("What colour is the tag?")).toBeVisible();
    expect(
      screen.getByText("The mail to the sender was not sent.")
    ).toBeVisible();
  });

  it("says that the contact details were removed instead of showing gaps", async () => {
    loads.loadRequest.mockResolvedValue(
      ok(
        detail({
          contact_removed_at: "2026-12-24T02:30:00Z",
          sender_name: null,
          sender_email: null,
          details: null,
        })
      )
    );
    await one();
    expect(screen.getByText(REMOVED)).toBeVisible();
    expect(screen.queryByText("Sender")).toBeNull();
  });
});
