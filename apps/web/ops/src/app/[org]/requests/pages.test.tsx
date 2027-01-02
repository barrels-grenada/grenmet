import type { SenderRequestDetail } from "@barrelsgd/api-client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropAllWords } from "@/lib/kept-words";
import { detail, line, OFFICER, summary } from "@/test/request-fixtures";

const STAFFED = /Somebody reads the requests/u;
const loads = vi.hoisted(() => ({
  loadInbox: vi.fn(),
  loadRequest: vi.fn(),
  loadSettings: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/menu", () => ({
  menuFor: () => Promise.resolve({ requests: false, safety: false }),
}));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({
      accessToken: "tok",
      email: "a@example.com",
      userId: "11111111-1111-4111-8111-111111111111",
    }),
}));
vi.mock("@/lib/requests/load", () => ({ ...loads, REQUESTS_ON_PAGE: 25 }));
vi.mock("@/lib/requests/settings", () => ({
  loadSettings: loads.loadSettings,
  SETTINGS_CONFLICT: "Read the current settings.",
}));

import { ReportFrame } from "@/components/report-frame";
import type { Choices } from "@/lib/requests/load";
import RequestPage from "./[id]/page";
import RequestsPage from "./page";
import SettingsPage from "./settings/page";

const JANE = /REQ-7K4Q-X9MD-3HTP, Jane Reader/u;
const REMOVED = /contact details and answers were removed/u;
const NOT_ON = /or public requests is not switched on/u;
const PHONE = /Say how to answer, for example with a phone number/u;
const NOTHING_MAILED = /so nothing is mailed and this text is not kept/u;
const FILTERED = /No request here is "Done" with this filter/u;
const LONG_TEAM = "A".repeat(80);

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
const nobody: Choices | null = { people: [], teams: [] };
function one(request: SenderRequestDetail, choices = nobody) {
  loads.loadRequest.mockResolvedValue(ok({ choices, request }));
  return show(
    RequestPage({ params: Promise.resolve({ org, id: request.id }) })
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  dropAllWords();
});

it("asks for a fresh confirmation when returning to request settings", async () => {
  loads.loadSettings.mockResolvedValue(
    ok({
      airports: [],
      can_change: true,
      open_kinds: [],
      retention_days: 30,
      teams: [],
    })
  );
  const open = () => show(SettingsPage({ params: Promise.resolve({ org }) }));
  const tick = () => screen.getByRole("checkbox", { name: STAFFED });
  await open();
  fireEvent.click(tick());
  fireEvent.input(screen.getByRole("spinbutton"), { target: { value: "45" } });
  cleanup();
  await open();
  expect(screen.getByRole("spinbutton")).toHaveValue(45);
  expect(tick()).not.toBeChecked();
});

describe("the inbox", () => {
  it("offers only the kinds the reader may see", async () => {
    loads.loadInbox.mockResolvedValue(
      ok({ count: 0, data: [], visible_kinds: ["noise"] })
    );
    await list();
    expect(
      screen.getByRole("option", { name: "Noise complaint" })
    ).toBeInTheDocument();
    expect(screen.queryByText("Camera footage request")).toBeNull();
  });
  it("wraps a long team name in the inbox", async () => {
    loads.loadInbox.mockResolvedValue(
      ok({ count: 1, data: [summary({ team: LONG_TEAM })] })
    );
    await list();
    expect(screen.getByText(LONG_TEAM).parentElement).toHaveClass(
      "wrap-anywhere"
    );
  });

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
    expect(screen.getByRole("link", { name: "Ask for access" })).toBeVisible();
  });
});

describe("one request", () => {
  it("shows the noise report without attribution", async () => {
    await one(
      detail({
        kind: "noise",
        details: {
          kind: "noise",
          occurred_on: "2026-12-22",
          heard_at: "10:00",
          place: "Example Hill",
          sound: "A rumble",
          frequency: "Twice",
        },
      })
    );
    expect(screen.getByText("Twice")).toBeVisible();
    expect(screen.getByText("A rumble")).toBeVisible();
    expect(screen.queryByText("Airline or operator")).toBeNull();
  });

  it("shows a footage decision without a free text reply", async () => {
    await one(
      detail({
        kind: "footage",
        needs_approval: true,
        steps: ["approve", "reject"],
        details: {
          kind: "footage",
          occurred_on: "2026-12-22",
          from_time: "09:45",
          to_time: "10:00",
          place: "Example Square",
          reason: "Find a case",
          in_footage: "unsure",
          case_reference: "EX-42",
        },
      })
    );
    expect(screen.getByText("The sender is not sure")).toBeVisible();
    expect(screen.getByText("EX-42")).toBeVisible();
    expect(screen.getByText("Approve and mail it")).toBeInTheDocument();
    expect(screen.getByText("Refuse and mail it")).toBeInTheDocument();
    expect(document.querySelector("textarea")).toBeNull();
  });
  it("shows the assignee at each step alongside the person who assigned it", async () => {
    await one(
      detail({
        history: [
          line(),
          line({
            action: "assigned",
            actor_user_id: OFFICER,
            actor_name: "Jo Example",
            assignee_user_id: "33333333-3333-4333-8333-333333333333",
            assignee_name: "Bo Example",
          }),
          line({
            action: "assigned",
            assignee_user_id: OFFICER,
            assignee_name: null,
          }),
          line({ action: "assigned" }),
        ],
      })
    );
    expect(
      screen.getByText("Assigned to Bo Example").closest("li")
    ).toHaveTextContent("by Jo Example");
    expect(
      screen.getByText("Assigned to a colleague without a name")
    ).toBeVisible();
    expect(screen.getByText("Assignment changed")).toBeVisible();
  });

  it("wraps a long team name in the request header", async () => {
    await one(detail({ team: LONG_TEAM }));
    expect(
      screen.getByText(`Not assigned to a person, team ${LONG_TEAM}`)
    ).toHaveClass("wrap-anywhere");
  });

  it("shows the answers, the sender and what became of each mail", async () => {
    await one(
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
    );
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
    await one(
      detail({
        contact_removed_at: "2026-12-24T02:30:00Z",
        sender_name: null,
        sender_email: null,
        details: null,
      })
    );
    expect(screen.getByText(REMOVED)).toBeVisible();
    expect(screen.queryByText("Sender")).toBeNull();
  });
});

describe("what to do now", () => {
  const button = (name: string) => screen.queryByRole("button", { name });
  const EVERY_OPEN = [
    "start",
    "wait",
    "assign",
    "note",
    "complete",
    "decline",
  ] as const;

  it("offers only the steps FastAPI names", async () => {
    await one(detail({ steps: ["note"] }));
    expect(button("Save the note")).toBeInTheDocument();
    for (const name of ["Take it", "Mail the question", "Save"]) {
      expect(button(name)).toBeNull();
    }
    cleanup();
    await one(detail());
    expect(screen.getByText("You can read this request only.")).toBeVisible();
  });

  it("offers to take it, and to start only once it is one's own", async () => {
    await one(detail({ steps: [...EVERY_OPEN] }));
    expect(button("Take it")).toBeVisible();
    expect(button("Start work")).toBeNull();
    cleanup();
    await one(detail({ assignee_user_id: OFFICER, steps: [...EVERY_OPEN] }));
    expect(button("Take it")).toBeNull();
    expect(button("Start work")).toBeVisible();
  });

  it("sends who opened the page and how far the history was", async () => {
    await one(detail({ history: [line(), line()], steps: ["complete"] }));
    const form = button("Mark as done and mail it")?.closest("form");
    if (!form) throw new Error("no form");
    expect(Object.fromEntries(new FormData(form))).toEqual({
      answer: "",
      items: "/",
      seen: "2",
      writer: OFFICER,
    });
    expect(button("Decline and mail it")).toBeNull();
  });

  it("asks for a way to answer in a question about assistance", async () => {
    await one(detail({ kind: "assistance", details: null, steps: ["wait"] }));
    expect(screen.getByText(PHONE)).toBeInTheDocument();
  });

  it("promises no mail after the contact details were removed", async () => {
    await one(
      detail({
        contact_removed_at: "2026-12-24T02:30:00Z",
        needs_approval: true,
        steps: ["reject"],
      })
    );
    expect(button("Refuse")).toBeInTheDocument();
    expect(screen.getByText(NOTHING_MAILED)).toBeInTheDocument();
  });

  it("names a holder who left and a team taken out of the settings", async () => {
    await one(
      detail({
        assignee_user_id: "33333333-3333-4333-8333-333333333333",
        assignee_name: "Bo Example",
        steps: ["assign"],
        team: "Old team",
      }),
      { people: [{ user_id: OFFICER, name: null }], teams: ["Terminal desk"] }
    );
    expect(screen.getByLabelText("Person")).toHaveDisplayValue(
      "Bo Example (can no longer open it)"
    );
    expect(screen.getByLabelText("Team")).toHaveDisplayValue("Old team");
    cleanup();
    await one(detail({ steps: ["assign"] }), null);
    expect(
      screen.getByText("The list of colleagues could not be read.")
    ).toBeVisible();
  });
});
