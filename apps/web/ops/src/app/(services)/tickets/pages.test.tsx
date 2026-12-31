import type { TicketOptionsPublic } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  api: {
    getOptions: vi.fn(),
    getTicket: vi.fn(),
    listMine: vi.fn(),
    listTeam: vi.fn(),
    listTeamPeople: vi.fn(),
  },
  flash: vi.fn(),
  on: vi.fn(),
  reports: vi.fn(),
}));
vi.mock("@/lib/tickets/switch", () => ({ ticketsOn: mocks.on }));
vi.mock("@/lib/tickets/api", () => ({ PAGE_SIZE: 20, ...mocks.api }));
vi.mock("@/lib/tickets/load", async (original) => ({
  ...(await original<object>()),
  safetyReports: mocks.reports,
}));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({ accessToken: "tok", email: "a@b.test", userId: ME }),
}));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (name === "ops_flash" ? mocks.flash() : undefined),
    }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { OpsApiError } from "@/lib/api";
import {
  anEvent,
  aTicket,
  forTheTeam,
  ME,
  OTHER,
  TICKET,
} from "@/test/ticket-fixtures";
import TicketPage from "./[id]/page";
import NewTicketPage from "./new/page";
import TicketsPage from "./page";
import TeamTicketsPage from "./team/[kind]/page";

const PRINTER = /bag tag printer/u;
const IT = /IT Services/u;
const UUID = /^[0-9a-f-]{36}$/u;
const NOT_OPEN = /Something else.*Not open yet/u;
const COMPUTERS = /Computers/u;
const WHAT_WAS_DONE = /^What was done/u;

const options = (over: Partial<TicketOptionsPublic> = {}) => ({
  kinds: [
    { kind: "computers", open: true },
    { kind: "other", open: true },
  ],
  teams: [],
  ...over,
});
const listOf = (...data: unknown[]) => ({
  count: data.length,
  data,
  page: 1,
  size: 20,
});
const TEAM = {
  teams: [{ in_progress: 1, kind: "computers", received: 4 }],
} as const;

const mine = async (query = {}) =>
  render(await TicketsPage({ searchParams: Promise.resolve(query) }));
const one = async () =>
  render(await TicketPage({ params: Promise.resolve({ id: TICKET }) }));
const form = async () => render(await NewTicketPage());
const team = async (query = {}, kind = "computers") =>
  render(
    await TeamTicketsPage({
      params: Promise.resolve({ kind }),
      searchParams: Promise.resolve(query),
    })
  );

beforeEach(() => {
  vi.resetAllMocks();
  mocks.on.mockResolvedValue(true);
  mocks.api.getOptions.mockResolvedValue(options());
  mocks.api.listMine.mockResolvedValue(listOf());
  mocks.api.listTeam.mockResolvedValue(listOf());
  mocks.api.listTeamPeople.mockResolvedValue({
    data: [
      { id: ME, name: "Ada" },
      { id: OTHER, name: "Ben Charles" },
    ],
  });
  mocks.reports.mockResolvedValue([]);
});

it.each([
  ["my tickets", mine],
  ["the form", form],
  ["a ticket", one],
  ["a team's list", team],
])("shows nothing of %s while tickets are off", async (_, open) => {
  mocks.on.mockResolvedValue(false);
  await expect(open()).rejects.toThrow("not found");
  expect(mocks.api.getOptions).not.toHaveBeenCalled();
});

describe("my tickets", () => {
  it("leads with the one button, and offers no team list", async () => {
    await mine();
    expect(
      screen.getByRole("link", { name: "Report something" })
    ).toHaveAttribute("href", "/tickets/new");
    expect(screen.getByText("You have no open tickets.")).toBeInTheDocument();
    expect(screen.queryByText("IT Services")).toBeNull();
  });

  it("says in words where each ticket stands", async () => {
    mocks.api.listMine.mockResolvedValue(
      listOf(
        aTicket({
          assignee: { id: OTHER, name: "Ben Charles" },
          state: "in_progress",
        })
      )
    );
    await mine();
    const row = screen.getByRole("link", { name: PRINTER });
    expect(row).toHaveAttribute("href", `/tickets/${TICKET}`);
    expect(row).toHaveTextContent("Being handled");
    expect(row).toHaveTextContent("Ben Charles has it.");
  });

  it("shows the closed ones and further pages by their address", async () => {
    mocks.api.listMine.mockResolvedValue({ ...listOf(aTicket()), count: 41 });
    await mine({ closed: "1", page: "2" });
    expect(mocks.api.listMine).toHaveBeenCalledWith("tok", {
      closed: true,
      page: 2,
    });
    expect(screen.getByRole("link", { name: "Closed" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/tickets?closed=1&page=3"
    );
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      "/tickets?closed=1"
    );
  });

  it("links a team to its list, with what waits", async () => {
    mocks.api.getOptions.mockResolvedValue(options({ teams: [...TEAM.teams] }));
    await mine();
    const link = screen.getByRole("link", { name: IT });
    expect(link).toHaveAttribute("href", "/tickets/team/computers");
    expect(link).toHaveTextContent("4 new, 1 being handled");
  });

  it("shows the outcome of the last form", async () => {
    mocks.flash.mockReturnValue({ value: "ok.ticket-pass-on" });
    await mine();
    expect(screen.getByRole("status")).toHaveTextContent("Passed on");
  });

  it.each([
    [403, "employment record"],
    [503, "could not be loaded"],
  ])("says why there is nothing after a %i", async (status, words) => {
    mocks.api.listMine.mockRejectedValue(new OpsApiError(status));
    await mine();
    expect(screen.getByRole("alert")).toHaveTextContent(words);
  });

  it("comes back after a sign-in", async () => {
    mocks.api.listMine.mockRejectedValue(new OpsApiError(401));
    await expect(mine({ closed: "1" })).rejects.toThrow(
      "redirect /signin?returnTo=%2Ftickets%3Fclosed%3D1"
    );
  });
});

describe("report something", () => {
  it("asks what, where and what is wrong, and chooses nothing itself", async () => {
    const { container } = await form();
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).not.toBeChecked();
    }
    expect(screen.getByLabelText("Where is it?")).toBeRequired();
    expect(screen.getByLabelText("What is wrong?")).toBeRequired();
    expect(container.querySelector("form")).toHaveAttribute(
      "action",
      "/api/tickets/new"
    );
    expect(container.querySelector("[name=writer]")).toHaveValue(ME);
    expect(
      container.querySelector("[name=request]")?.getAttribute("value")
    ).toMatch(UUID);
  });

  it("explains a kind that nobody looks after", async () => {
    mocks.api.getOptions.mockResolvedValue(
      options({
        kinds: [
          { kind: "computers", open: true },
          { kind: "other", open: false },
        ],
      })
    );
    await form();
    expect(screen.getByRole("radio", { name: NOT_OPEN })).toBeDisabled();
    expect(screen.getByRole("radio", { name: COMPUTERS })).toBeChecked();
  });

  it("offers no form when nobody looks after any", async () => {
    mocks.api.getOptions.mockResolvedValue(
      options({ kinds: [{ kind: "computers", open: false }] })
    );
    await form();
    expect(screen.getByRole("alert")).toHaveTextContent("cannot be sent yet");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("sends what is unsafe to its own place", async () => {
    mocks.reports.mockResolvedValue([{ name: "GAA", url: "/gaa/safety/new" }]);
    await form();
    expect(screen.getByText("Could somebody get hurt?")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Write a safety report" })
    ).toHaveAttribute("href", "/gaa/safety/new");
  });
});

describe("one ticket", () => {
  const show = (ticket: ReturnType<typeof aTicket>, teams = false) => {
    mocks.api.getTicket.mockResolvedValue(ticket);
    if (teams) {
      mocks.api.getOptions.mockResolvedValue(
        options({ teams: [...TEAM.teams] })
      );
    }
    return one();
  };
  const buttons = () =>
    screen
      .queryAllByRole("button", { hidden: true })
      .map(({ textContent }) => textContent);

  it("lets the reporter write or close it, and nothing else", async () => {
    const { container } = await show(
      aTicket({ can: { withdraw: true, write: true } })
    );
    // The message names the team it is for.
    expect(container.querySelector("[name=kind]")).toHaveValue("computers");
    expect(
      screen.getByRole("heading", { level: 1, name: "Ticket T-12" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "It is on the list of IT Services. Nobody has taken it yet."
      )
    ).toBeInTheDocument();
    expect(buttons()).toEqual(["Close my ticket", "Send the message"]);
    expect(mocks.api.listTeamPeople).not.toHaveBeenCalled();
  });

  it("lets the reporter say that it is still broken", async () => {
    await show(
      aTicket({
        can: { reopen: true },
        events: [anEvent({ action: "finished", text: "New cable" })],
        state: "done",
      })
    );
    expect(
      screen.getByRole("region", { name: "What was done" })
    ).toHaveTextContent("New cable");
    expect(screen.getByText("It is still broken")).toBeInTheDocument();
    expect(buttons()).toEqual(["Open it again"]);
  });

  it("lets the team take it with one press", async () => {
    const { container } = await show(forTheTeam(), true);
    expect(buttons()).toEqual([
      "Take it",
      "It is done",
      "Give it",
      "Pass it on",
      "Send the message",
    ]);
    const take = container.querySelector(`form[action$="/assign"]`);
    expect(take?.querySelector("[name=person_id]")).toHaveValue(ME);
    expect(take?.querySelector("[name=version]")).toHaveValue("3");
    expect(
      screen.getByRole("link", { name: "List of IT Services" })
    ).toBeInTheDocument();
  });

  it("asks who has it what was done, and offers the colleagues", async () => {
    await show(
      forTheTeam({ assignee: { id: ME, name: "Ada" }, state: "in_progress" }),
      true
    );
    expect(screen.getByText("You are handling it.")).toBeInTheDocument();
    expect(buttons()).not.toContain("Take it");
    expect(screen.getByLabelText(WHAT_WAS_DONE)).toBeVisible();
    const who = screen.getByLabelText("Who takes it", { exact: false });
    expect(
      within(who)
        .getAllByRole("option", { hidden: true })
        .map(({ textContent }) => textContent)
    ).toEqual(["Choose a person", "Ben Charles"]);
  });

  it("still opens when the colleagues cannot be read", async () => {
    mocks.api.listTeamPeople.mockRejectedValue(new OpsApiError(503));
    await show(forTheTeam(), true);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "colleagues could not be loaded"
    );
    expect(buttons()).toContain("Take it");
  });

  it("offers no team that nobody is in", async () => {
    mocks.api.getTicket.mockResolvedValue(forTheTeam());
    mocks.api.getOptions.mockResolvedValue(
      options({
        kinds: [
          { kind: "computers", open: true },
          { kind: "other", open: false },
        ],
      })
    );
    await one();
    expect(buttons()).not.toContain("Pass it on");
  });

  it("tells the history in sentences, with the words of each", async () => {
    const ben = { id: OTHER, name: "Ben Charles" };
    const ada = { id: ME, name: "Ada" };
    const step = (id: number, over: Parameters<typeof anEvent>[0]) =>
      anEvent({ id: `00000000-0000-4000-8000-00000000000${id}`, ...over });
    await show(
      aTicket({
        events: [
          step(1, {}),
          step(2, { action: "passed_on", author: ben, kind: "computers" }),
          step(3, { action: "assigned", author: ben, person: ben }),
          step(4, { action: "assigned", author: ben, person: ada }),
          step(5, { action: "message", author: ben, text: "Which desk?" }),
          step(6, { action: "finished", author: ben, text: "New cable" }),
          step(7, { action: "withdrawn" }),
        ],
      })
    );
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(
      items.map((item) => item.querySelector("span")?.textContent)
    ).toEqual([
      "You reported it",
      "Ben Charles passed it on to IT Services",
      "Ben Charles took it",
      "Ben Charles gave it to you",
      "Ben Charles wrote",
      "Ben Charles finished it",
      "You no longer need it",
    ]);
    expect(items[4]).toHaveTextContent("Which desk?");
  });

  it.each([404, 422])("is not found after a %i", async (status) => {
    mocks.api.getTicket.mockRejectedValue(new OpsApiError(status));
    await expect(one()).rejects.toThrow("not found");
  });
});

describe("a team's list", () => {
  it("starts with what is new, and says who reported it", async () => {
    mocks.api.getOptions.mockResolvedValue(options({ teams: [...TEAM.teams] }));
    mocks.api.listTeam.mockResolvedValue(listOf(forTheTeam()));
    await team();
    expect(mocks.api.listTeam).toHaveBeenCalledWith("tok", "computers", {
      mine: false,
      page: 1,
      state: "received",
    });
    expect(screen.getByRole("link", { name: "New 4" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(screen.getByRole("link", { name: PRINTER })).toHaveTextContent(
      "Reported by Ben Charles"
    );
  });

  it.each([
    ["mine", { mine: true, page: 1, state: "in_progress" }],
    ["handled", { mine: false, page: 1, state: "in_progress" }],
    ["done", { mine: false, page: 1, state: "done" }],
    ["withdrawn", { mine: false, page: 1, state: "withdrawn" }],
    ["nonsense", { mine: false, page: 1, state: "received" }],
  ])("shows %s", async (show, filter) => {
    await team({ show });
    expect(mocks.api.listTeam).toHaveBeenCalledWith("tok", "computers", filter);
  });

  it("is for the team only", async () => {
    mocks.api.listTeam.mockRejectedValue(new OpsApiError(403));
    await team();
    expect(screen.getByRole("alert")).toHaveTextContent("for its own team");
  });

  it("knows no other team", async () => {
    await expect(team({}, "cleaning")).rejects.toThrow("not found");
  });
});
