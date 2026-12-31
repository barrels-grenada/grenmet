import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadApply: vi.fn(),
  loadPass: vi.fn(),
  loadPasses: vi.fn(),
}));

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
      userId: "u-me",
    }),
}));
vi.mock("@/lib/passes/data", () => loads);

import { Ask } from "@/components/passes/ask";
import { ReportFrame } from "@/components/report-frame";
import { WriterProvider } from "@/components/writer";
import PassPage from "./[id]/page";
import ApplyPage from "./apply/page";
import PassesPage from "./page";

const FROM_LAST = /^From your application of/u;
const NAME = /Your name/u;
const AGREE = /I agree|agree to them/u;
const NOT_PUBLISHED = /Nobody can apply yet/u;
const TAKE_BACK = /Take the card back/u;
const OWN = /Another person decides/u;
const REVOKED_BEFORE = /Another pass of this person was revoked/u;
const VALID = "P1 is valid.";

async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}
const ok = (data: unknown) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data,
});
const params = Promise.resolve({ id: "p-1", org: "gaa" });
const none = Promise.resolve({});

const pass = (extra: object = {}) => ({
  account_name: "Ada Example",
  action: "new",
  agreed_at: "2026-12-24T11:00:00Z",
  applicant_name: "Ada Example",
  company: "Example Handling",
  conditions_version: "1",
  created_at: "2026-12-24T11:00:00Z",
  id: "p-1",
  issued_at: null,
  issued_by: null,
  level: "Landside",
  level_code: "landside",
  mine: false,
  note: null,
  number: null,
  phone: "4735550100",
  previous_id: null,
  reason: null,
  second_allowed: false,
  status: "submitted",
  valid_from: null,
  valid_to: null,
  left: false,
  revoked_before: false,
  to_collect: false,
  version: 3,
  ...extra,
});
const level = {
  code: "landside",
  enabled: true,
  label: "Landside",
  max_months: 12,
};
const sent = (name: string) =>
  Object.fromEntries(
    new FormData(
      screen.getByRole("button", { name }).closest("form") ?? undefined
    )
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-12-24T16:00:00Z");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("applying", () => {
  const data = (extra: object = {}) =>
    ok({
      about: null,
      can: new Set(["passes.applications.submit"]),
      conditions: {
        published_at: "2026-12-01T12:00:00Z",
        text: "Wear it.",
        version: "4",
      },
      levels: [level, { ...level, code: "old", enabled: false, label: "Old" }],
      me: { can: [], name: "Ada Example", phone: null, user_id: "u-me" },
      own: [],
      ...extra,
    });

  it("fills in what is known, and leaves the choice and the tick empty", async () => {
    loads.loadApply.mockResolvedValue(data());
    await show(ApplyPage({ params, searchParams: none }));
    expect(sent("Send the application")).toMatchObject({
      action: "",
      applicant_name: "Ada Example",
      company: "Example Airport",
      conditions_version: "4",
      level_code: "",
      phone: "",
      previous_id: "",
    });
    expect(screen.getByText("Your account has no phone number.")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: AGREE })).not.toBeChecked();
    expect(screen.queryByRole("option", { name: "Old" })).toBeNull();
  });

  it("starts a renewal from the pass it is about", async () => {
    const about = pass({ mine: true, note: "Old note", status: "issued" });
    loads.loadApply.mockResolvedValue(data({ about, own: [about] }));
    const searchParams = Promise.resolve({ about: "p-1", for: "renewal" });
    await show(ApplyPage({ params, searchParams }));
    expect(loads.loadApply).toHaveBeenCalledWith("tok", "gaa", "p-1");
    expect(sent("Send the application")).toMatchObject({
      action: "renewal",
      level_code: "landside",
      note: "",
      phone: "4735550100",
      previous_id: "p-1",
    });
    expect(screen.getAllByText(FROM_LAST)).toHaveLength(3);
  });

  it("shows no form before the conditions are published", async () => {
    loads.loadApply.mockResolvedValue(data({ conditions: null }));
    await show(ApplyPage({ params, searchParams: none }));
    expect(screen.getByText(NOT_PUBLISHED)).toBeVisible();
    expect(screen.queryByLabelText(NAME)).toBeNull();
  });
});

it("offers renewal and replacement again after a future replacement is cancelled", async () => {
  loads.loadPasses.mockResolvedValue(
    ok({
      can: new Set(["passes.applications.submit"]),
      own: [
        pass({
          action: "replacement",
          cancelled_before_use_at: "2026-12-24T15:00:00Z",
          id: "p-2",
          previous_id: "p-1",
          status: "lost",
          valid_from: "2026-12-25",
        }),
        pass({
          status: "issued",
          valid_from: "2026-11-24",
          valid_to: "2027-01-24",
        }),
      ],
      team: null,
    })
  );
  await show(PassesPage({ params, searchParams: none }));
  expect(screen.getByRole("link", { name: "Renew it" })).toHaveAttribute(
    "href",
    "/gaa/passes/apply?about=p-1&for=renewal"
  );
  expect(
    screen
      .getAllByRole("link", { name: "Ask for a new card" })
      .map((link) => link.getAttribute("href"))
  ).toContain("/gaa/passes/apply?about=p-1&for=replacement");
});

describe("the security team", () => {
  const all = new Set([
    "passes.applications.approve",
    "passes.applications.refuse",
    "passes.applications.return",
    "passes.cards.issue",
    "passes.cards.lost",
    "passes.cards.return",
  ]);
  const one = (item: object, previous: object | null = null) =>
    loads.loadPass.mockResolvedValue(
      ok({ can: all, level, pass: item, previous })
    );

  it("decides on the version that was read, with the longest day filled in", async () => {
    one(pass());
    await show(PassPage({ params }));
    expect(sent("Approve it")).toEqual({
      last_day: "2027-12-24",
      version: "3",
      writer: "u-me",
    });
  });

  it("offers no decision on an own application", async () => {
    one(pass({ mine: true }));
    await show(PassPage({ params }));
    expect(screen.getByText(OWN)).toBeVisible();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("starts a renewed pass after the present one", async () => {
    one(
      pass({ action: "renewal", status: "approved", valid_to: "2027-12-24" }),
      pass({ status: "issued", valid_to: "2027-01-31" })
    );
    await show(PassPage({ params }));
    expect(sent("Issue the pass")).toMatchObject({
      number: "",
      valid_from: "2027-02-01",
    });
  });

  it("takes back a card that ended, also before the nightly job", async () => {
    one(
      pass({
        number: "P1",
        status: "issued",
        valid_from: "2026-01-01",
        valid_to: "2026-12-23",
      })
    );
    await show(PassPage({ params }));
    expect(screen.getByText("Ended")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Take the card back and end the pass",
      })
    ).toBeVisible();
  });

  it.each(["issued", "revoked"])(
    "asks someone else to record the return of an own %s card",
    async (status) => {
      one(
        pass({
          mine: true,
          number: "P1",
          status,
          to_collect: status === "revoked",
        })
      );
      await show(PassPage({ params }));
      expect(
        screen.getByText("Ask another desk officer to take back your card.")
      ).toBeVisible();
      expect(screen.queryByRole("button", { name: TAKE_BACK })).toBeNull();
      const loss = screen.queryByRole("button", { name: "Report it lost" });
      // The loss form is folded until somebody opens it.
      if (status === "issued") expect(loss).toBeInTheDocument();
      else expect(loss).toBeNull();
    }
  );

  it("can apply for a pass too, beside the list of the team", async () => {
    const team = { count: 0, data: [], page: 1, size: 100 };
    const can = new Set([...all, "passes.applications.submit"]);
    loads.loadPasses.mockResolvedValue(ok({ can, own: null, team }));
    await show(PassesPage({ params, searchParams: none }));
    expect(
      screen.getByRole("link", { name: "Apply for a pass" })
    ).toHaveAttribute("href", "/gaa/passes/apply");
  });

  it("issues no card to somebody who left, or after the approved last day", async () => {
    const approved = { status: "approved", valid_to: "2027-12-24" };
    for (const extra of [{ left: true }, { valid_to: "2026-12-23" }]) {
      one(pass({ ...approved, ...extra }));
      await show(PassPage({ params }));
      expect(
        screen.queryByRole("button", { name: "Issue the pass" })
      ).toBeNull();
      cleanup();
    }
  });

  it("asks for the card of a revoked pass, and tells of it at the next decision", async () => {
    one(pass({ number: "P1", status: "revoked", to_collect: true }));
    await show(PassPage({ params }));
    expect(screen.getByText("The card has not been handed in.")).toBeVisible();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    cleanup();
    one(pass({ revoked_before: true }));
    await show(PassPage({ params }));
    expect(screen.getByText(REVOKED_BEFORE)).toBeVisible();
  });

  it("asks for the chosen list, and for what waits when the choice is unknown", async () => {
    const team = { count: 0, data: [], page: 1, size: 100 };
    loads.loadPasses.mockResolvedValue(ok({ can: all, own: null, team }));
    for (const [asked, filter] of [
      ["collect", { to_collect: true }],
      ["constructor", { waiting: true }],
    ] as const) {
      const searchParams = Promise.resolve({ show: asked });
      await show(PassesPage({ params, searchParams }));
      expect(loads.loadPasses).toHaveBeenLastCalledWith("tok", "gaa", filter);
    }
  });
});

it("never leaves an answer beside another number", async () => {
  const answer = { answer: { good: true, text: VALID }, kind: "ok" };
  const fetched = vi.fn().mockResolvedValue(Response.json(answer));
  vi.stubGlobal("fetch", fetched);
  render(
    <WriterProvider id="u-me">
      <Ask
        action="/api"
        base="/gaa/passes"
        button="Check it"
        hint=""
        label="Number"
        name="number"
      />
    </WriterProvider>
  );
  const field = screen.getByLabelText("Number");
  fireEvent.change(field, { target: { value: "P1" } });
  fireEvent.click(screen.getByRole("button", { name: "Check it" }));
  expect(await screen.findByText(VALID)).toBeVisible();
  // The routes refuse a form that does not say who opened it.
  expect(JSON.parse(fetched.mock.calls[0]?.[1].body)).toEqual({
    number: "P1",
    writer: "u-me",
  });
  fireEvent.change(field, { target: { value: "P2" } });
  expect(screen.queryByText(VALID)).toBeNull();

  // An answer that comes after the number changed is dropped.
  let late: (response: Response) => void = () => undefined;
  fetched.mockReturnValue(
    new Promise<Response>((resolve) => {
      late = resolve;
    })
  );
  fireEvent.click(screen.getByRole("button", { name: "Check it" }));
  fireEvent.change(field, { target: { value: "P3" } });
  late(Response.json(answer));
  await waitFor(() => expect(screen.queryByText("Asking…")).toBeNull());
  expect(screen.queryByText(VALID)).toBeNull();
});
