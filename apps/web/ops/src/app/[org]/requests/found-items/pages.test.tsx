import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detail, foundItem } from "@/test/request-fixtures";

const loads = vi.hoisted(() => ({ loadItem: vi.fn(), loadItems: vi.fn() }));
const session = vi.hoisted(() => vi.fn());
const getSession = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/safety/load", () => ({ hasSafety: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession,
  requireSession: session,
}));
vi.mock("@/lib/requests/found", () => ({
  ...loads,
  ITEM_CONFLICT: "",
  ITEMS_ON_PAGE: 25,
}));

import { redirect } from "next/navigation";
import { POST } from "@/app/api/org/[org]/requests/found-items/[id]/change/route";
import { ReportFrame } from "@/components/report-frame";
import { FoundItems } from "@/components/requests/request-parts";
import FoundItemPage from "./[id]/page";
import FoundItemsPage from "./page";

const REQUEST = "req_00000000000000a1";
const OTHER_REQUEST = "req_00000000000000b2";
const BACKPACK = /Bag or luggage, FND-/u;
const NO_AIRPORTS = /The list of airports could not be read/u;
const MATCHED = /One item is matched to this request/u;
const FROM_THERE = /open the lost property request/u;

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
const list = (
  asked: Record<string, string>,
  canAdd = true,
  airports = [""],
  item = foundItem()
) => {
  const items = { can_add: canAdd, count: 1, data: [item] };
  loads.loadItems.mockResolvedValue(
    ok({ airports: airports.filter(Boolean), items })
  );
  return show(
    FoundItemsPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve(asked),
    })
  );
};
const one = (item: ReturnType<typeof foundItem>, request?: string) => {
  loads.loadItem.mockResolvedValue(ok(item));
  return show(
    FoundItemPage({
      params: Promise.resolve({ org: "gaa", id: item.id }),
      searchParams: Promise.resolve({ request }),
    })
  );
};
const button = (name: string) => screen.queryByRole("button", { name });

beforeEach(() => {
  vi.clearAllMocks();
  session.mockResolvedValue({
    accessToken: "tok",
    email: "a@example.com",
    userId: "u",
  });
});
afterEach(cleanup);

describe("found items", () => {
  it("are looked for from a request, which goes along to the item", async () => {
    const request = detail({ steps: ["match"] });
    render(<FoundItems base="/gaa/requests" request={request} />);
    const link = screen.getByRole("link").getAttribute("href") ?? "";
    expect(link).toBe(
      `/gaa/requests/found-items?category=bag&from=2026-12-22&request=${REQUEST}`
    );
    cleanup();
    await list(Object.fromEntries(new URLSearchParams(link.split("?")[1])));
    expect(loads.loadItems).toHaveBeenCalledWith("tok", "gaa", {
      category: "bag",
      from: "2026-12-22",
      page: 1,
      state: "stored",
    });
    expect(screen.getByRole("link", { name: BACKPACK })).toHaveAttribute(
      "href",
      `/gaa/requests/found-items/${foundItem().id}?request=${REQUEST}`
    );
  });

  it("are no link for a reader who may not open them", () => {
    const matched = detail({ found_item_ids: [foundItem().id] });
    render(<FoundItems base="/gaa/requests" request={matched} />);
    expect(screen.getByRole("link")).toBeVisible();
    cleanup();
    const request = { ...matched, can_open_found_items: false };
    render(<FoundItems base="/gaa/requests" request={request} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(MATCHED)).toBeVisible();
  });

  it.each([true, false])(
    "shows collected and outstanding items with item access %s",
    (opens) => {
      const outstanding = foundItem().id;
      const collected = "fnd_00000000000000c3";
      const request = detail({
        can_open_found_items: opens,
        collected_item_ids: [collected],
        found_item_ids: [outstanding, collected],
      });
      render(<FoundItems base="/gaa/requests" request={request} />);
      if (opens) {
        expect(
          screen.getByRole("link", { name: "Collected item 2" })
        ).toHaveAttribute(
          "href",
          `/gaa/requests/found-items/${collected}?request=${REQUEST}`
        );
        expect(
          screen.getByRole("link", { name: "Matched item 1" })
        ).toHaveAttribute(
          "href",
          `/gaa/requests/found-items/${outstanding}?request=${REQUEST}`
        );
      } else {
        expect(screen.getByText("One item has been collected.")).toBeVisible();
        expect(screen.getByText(MATCHED)).toBeVisible();
        expect(screen.queryByRole("link")).not.toBeInTheDocument();
      }
    }
  );

  it("lets a maximum-length location shrink and wrap", async () => {
    const place = "A".repeat(200);
    await list({}, false, [], foundItem({ place_found: place }));
    expect(screen.getByText(new RegExp(place, "u"))).toHaveClass(
      "min-w-0",
      "wrap-anywhere"
    );
  });

  it("fill in the only airport, and never the kind of item", async () => {
    await list({}, true, ["North"]);
    expect(screen.getByLabelText("Airport")).toHaveValue("North");
    const [kind] = screen.getAllByLabelText("Kind of item");
    expect(kind).toHaveDisplayValue("Choose…");
    cleanup();
    await list({}, true, ["North", "South"]);
    expect(screen.getByLabelText("Airport")).toHaveValue("");
    cleanup();
    await list({}, false);
    expect(button("Record the item")).toBeNull();
  });

  it("say when the airports could not be read", async () => {
    const items = { can_add: true, count: 0, data: [] };
    loads.loadItems.mockResolvedValue(ok({ airports: null, items }));
    await show(
      FoundItemsPage({
        params: Promise.resolve({ org: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(screen.getByText(NO_AIRPORTS)).toBeInTheDocument();
  });

  it("ignore an address that asks for something unknown", async () => {
    await list({
      category: "x",
      from: "2026-02-31",
      request: "../x",
      state: "y",
    });
    expect(loads.loadItems).toHaveBeenCalledWith("tok", "gaa", {
      category: undefined,
      from: undefined,
      page: 1,
      state: "stored",
    });
    expect(screen.getByRole("link", { name: "All requests" })).toBeVisible();
  });
});

describe("one found item", () => {
  it("returns an expired plain hand-over post to its originating request context", async () => {
    const item = foundItem();
    const path = `/gaa/requests/found-items/${item.id}`;
    const origin = "https://ops.test";
    getSession.mockResolvedValueOnce(null);
    const response = await POST(
      new Request(`${origin}/api/org${path}/change?request=${REQUEST}`, {
        body: new URLSearchParams({
          change: "hand_over",
          handed_over_to: "Pat",
        }),
        headers: { cookie: "ops_session=expired", host: "ops.test", origin },
        method: "POST",
      }),
      { params: Promise.resolve({ org: "gaa", id: item.id }) }
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.pathname).toBe("/signin");
    expect(location.searchParams.get("returnTo")).toBe(
      `${path}?request=${REQUEST}`
    );
    expect(
      response.cookies.get(`ops_lost${path.replaceAll("/", ".")}`)?.value
    ).toBe("signed-out.post");
  });

  it.each([REQUEST, "jane@example.test"])(
    "keeps only a valid request in the sign-in return for %s",
    async (request) => {
      const item = foundItem();
      const path = `/gaa/requests/found-items/${item.id}`;
      const back = request === REQUEST ? `${path}?request=${REQUEST}` : path;
      const expired = new Error("redirect");
      session.mockRejectedValueOnce(expired);
      await expect(one(item, request)).rejects.toBe(expired);
      expect(session).toHaveBeenCalledWith(back);

      loads.loadItem.mockResolvedValueOnce({ kind: "signed-out" });
      const page = await FoundItemPage({
        params: Promise.resolve({ org: "gaa", id: item.id }),
        searchParams: Promise.resolve({ request }),
      });
      await ReportFrame(page.props as Parameters<typeof ReportFrame>[0]);
      expect(redirect).toHaveBeenCalledWith(
        `/signin?returnTo=${encodeURIComponent(back)}`
      );
    }
  );

  it("cannot hand over another request's item from a matched search", async () => {
    const matched = foundItem({
      request_id: OTHER_REQUEST,
      state: "matched",
      steps: ["hand_over"],
    });
    await list({ request: REQUEST, state: "matched" }, false, [], matched);
    const href =
      screen.getByRole("link", { name: BACKPACK }).getAttribute("href") ?? "";
    cleanup();
    await one(
      matched,
      new URL(href, "https://ops.test").searchParams.get("request") ?? undefined
    );
    expect(
      screen.getByText(
        "This item is matched to a different request. Open that request to record the hand-over."
      )
    ).toBeVisible();
    expect(screen.queryByText("Hand it over")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open the request it belongs to" })
    ).toHaveAttribute("href", `/gaa/requests/${OTHER_REQUEST}`);
  });

  it("is matched only on the way from a request", async () => {
    await one(foundItem({ steps: ["match"] }));
    expect(screen.getByText(FROM_THERE)).toBeVisible();
    expect(button("This is the item of the request")).toBeNull();
    cleanup();
    await one(foundItem({ steps: ["match"] }), REQUEST);
    expect(button("This is the item of the request")).toBeVisible();
  });

  it("starts a hand-over with an empty name and an empty tick", async () => {
    await one(
      foundItem({
        request_id: REQUEST,
        state: "matched",
        steps: ["hand_over"],
      }),
      REQUEST
    );
    const name = screen.getByLabelText("Who collected it");
    expect(name).toHaveValue("");
    // The browser offers no earlier collector.
    expect(name).toHaveAttribute("autocomplete", "off");
    expect(
      new FormData(name.closest("form") ?? undefined).get("origin_request_id")
    ).toBe(REQUEST);
    expect(screen.getByRole("checkbox", { hidden: true })).not.toBeChecked();
    expect(button("Record it")).toBeNull();
  });

  it("offers nothing once it left", async () => {
    await one(foundItem({ description: null, state: "handed_over" }));
    expect(screen.queryByText("What to do now")).toBeNull();
    expect(screen.getByText("Removed after the item left")).toBeVisible();
  });
});
