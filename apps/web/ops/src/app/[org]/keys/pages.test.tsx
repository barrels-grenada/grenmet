import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({ loadKey: vi.fn(), loadKeys: vi.fn() }));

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
vi.mock("@/lib/fleet/keys", () => ({ ...loads, KEY_CONFLICT: "" }));

import { ReportFrame } from "@/components/report-frame";
import { changeKeySchema } from "@/lib/fleet/key-inputs";
import KeyPage from "./[id]/page";
import KeysPage from "./page";

const ACCEPT = /^I have it now/u;
const LEFT_OUT = /1 more people are not in this list/u;
const LATE = /Late, was due back/u;
const TAKE_BACK = "Take it back";

const PASS_ON = /Pass it to a colleague/u;

async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}
const ok = (data: unknown) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data,
});
const params = Promise.resolve({ id: "k-1", org: "gaa" });
const none = Promise.resolve({});

const key = (extra: object = {}) => ({
  custody_id: "m-1",
  due_back_at: null,
  holder_company: null,
  holder_member_name: null,
  holder_name: null,
  holder_user_id: null,
  id: "k-1",
  left: false,
  loan_id: null,
  note: null,
  number: "Key 12",
  offer_id: null,
  offered_to: null,
  offered_to_me: false,
  opens: null,
  out_since: null,
  overdue: false,
  status: "in",
  vehicle_id: null,
  with_tenant: false,
  ...extra,
});
const out = (extra: object = {}) =>
  key({
    holder_member_name: "Ada Example",
    holder_user_id: "u-ada",
    loan_id: "l-1",
    out_since: "2026-12-24T11:00:00Z",
    status: "out",
    ...extra,
  });
const others = { leftOut: 1, people: [{ id: "u-ben", name: "Ben Example" }] };
const sent = (name: string | RegExp) =>
  Object.fromEntries(
    new FormData(
      screen.getAllByRole("button", { name })[0]?.closest("form") ?? undefined
    )
  );

afterEach(cleanup);

describe("a member's own keys", () => {
  it("answers the offer that is shown", async () => {
    const offered = out({ offer_id: "o-1", offered_to_me: true });
    loads.loadKeys.mockResolvedValue(
      ok({ can: new Set(), desk: null, mine: [offered], others })
    );
    await show(KeysPage({ params, searchParams: none }));
    const part = screen.getByRole("region", { name: "Offered to you" });
    expect(within(part).getByRole("button", { name: ACCEPT })).toBeVisible();
    expect(sent(ACCEPT)).toMatchObject({ loan_id: "l-1", offer_id: "o-1" });
    expect(screen.queryByText("Key desk")).toBeNull();
  });

  it("passes a key on to somebody chosen, and says who is missing", async () => {
    loads.loadKeys.mockResolvedValue(
      ok({
        can: new Set(["fleet.keys.hand_over"]),
        desk: null,
        mine: [out({ holder_user_id: "u-me" })],
        others,
      })
    );
    await show(KeysPage({ params, searchParams: none }));
    expect(sent("Offer the key")).toMatchObject({
      custody_id: "m-1",
      holder_user_id: "",
    });
    expect(screen.getByText(LEFT_OUT)).toBeInTheDocument();
  });
});

describe("the key desk", () => {
  it("changes only the note when the linked vehicle is outside the list", async () => {
    loads.loadKey.mockResolvedValue(
      ok({
        can: new Set(["fleet.keys.write", "fleet.vehicles.read"]),
        events: [],
        key: key({ vehicle_id: "00000000-0000-4000-8000-0000000000aa" }),
        others,
        vehicles: [],
      })
    );
    await show(KeyPage({ params }));
    fireEvent.change(
      screen.getByLabelText("Note (optional)", { exact: false }),
      {
        target: { value: "New note" },
      }
    );
    expect(changeKeySchema.parse(sent("Save the details"))).toEqual({
      changes: { note: "New note" },
      seen: { note: null },
    });
  });

  it("filters by one choice and ignores an unknown one", async () => {
    const desk = { count: 0, data: [] };
    loads.loadKeys.mockResolvedValue(
      ok({ can: new Set(), desk, mine: [], others })
    );
    for (const [asked, filter] of [
      [
        { q: " 12 ", show: "overdue" },
        { overdue: true, q: "12" },
      ],
      [{ show: "constructor" }, {}],
    ] as const) {
      await show(KeysPage({ params, searchParams: Promise.resolve(asked) }));
      expect(loads.loadKeys).toHaveBeenLastCalledWith("tok", "gaa", filter);
    }
  });

  const can = new Set([
    "fleet.keys.sign_out",
    "fleet.keys.take_back",
    "fleet.keys.report_lost",
    "fleet.keys.retire",
  ]);
  const one = (item: object, rights: ReadonlySet<string> = can) =>
    ok({ can: rights, events: [], key: item, others, vehicles: null });

  it("takes back the loan that is shown", async () => {
    loads.loadKey.mockResolvedValue(
      one(out({ due_back_at: "2026-12-24T12:00:00Z", overdue: true }))
    );
    await show(KeyPage({ params }));
    expect(screen.getByText("With Ada Example")).toBeVisible();
    expect(screen.getByText(LATE)).toBeVisible();
    expect(sent(TAKE_BACK)).toMatchObject({ custody_id: "m-1" });
    // The present date stands in the form, and is sent back as it was shown.
    expect(sent("Hand it over")).toMatchObject({
      due_back_at: "2026-12-24T08:00",
      "shown.due_back_at": "2026-12-24T08:00",
    });
    expect(screen.queryByText("Retire the key")).toBeNull();
  });

  it("does not sign out a key that a tenant has", async () => {
    loads.loadKey.mockResolvedValue(one(key({ with_tenant: true })));
    await show(KeyPage({ params }));
    expect(screen.getByText("With a tenant")).toBeVisible();
    expect(screen.queryByText("In storage")).toBeNull();
    expect(screen.queryByText("Retire the key")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign it out" })).toBeNull();
  });

  it("speaks of passing a key on only to who may do that", async () => {
    const own = key({ holder_user_id: "u-me", status: "out" });
    for (const may of [true, false]) {
      const rights = may ? ["fleet.keys.hand_over"] : [];
      loads.loadKey.mockResolvedValue(one(own, new Set(rights)));
      await show(KeyPage({ params }));
      expect(screen.queryAllByText(PASS_ON)).toHaveLength(may ? 1 : 0);
      cleanup();
    }
  });

  it("brings a lost key back only as found", async () => {
    loads.loadKey.mockResolvedValue(one(key({ status: "lost" })));
    await show(KeyPage({ params }));
    expect(screen.queryByRole("button", { name: TAKE_BACK })).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "It was found and is back in storage",
      })
    ).toBeVisible();
  });
});
