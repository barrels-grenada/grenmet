import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/page-account-client", async () => {
  const { createClient } = await import("@barrelsgd/api-client");
  return {
    useAccountClient: () =>
      createClient({
        baseURL: "http://localhost",
        headers: { "x-page-account": "page-user" },
      }),
  };
});

import { WarningsDesk } from "./warnings-desk";

const RE_1 = /access needed/u;
const RE_2 = /could not be loaded/u;
const RE_3 = /min left/u;
const RE_4 = /TGPY thunderstorm/u;
const RE_5 = /another forecaster must check/u;
const RE_6 = /someone else must issue/u;
const RE_7 = /changed after you read it/u;
const RE_8 = /letters, digits/u;
const RE_9 = /Queued, not confirmed sent/u;
const RE_10 = /Failed to send/u;

const RE_MORE = /More warnings exist/u;
const RE_TGZZ = /TGZZ thunderstorm/u;
const RE_ACCESS_FAILED = /could not check what you may do/u;
const RE_WHO = /could not tell who you are/u;
const RE_TIMELINE_CANCEL = /Cancelled by you: Storm moved away\./u;
const RE_VALIDITY_ENDED = /Validity ended/u;
const RE_DRAFTED = /Drafted by user alice/u;
const RE_CHECKED = /Checked by Carol Dean/u;
const RE_ISSUED = /Issued by user alice/u;
const RE_ENDED = /validity has ended/u;
const RE_STARTS = /Issued, starts/u;
const BASE = "http://localhost";
const ORG = {
  joined_at: "2026-01-01T00:00:00Z",
  membership_id: "m1",
  organisation: {
    id: "org1",
    kind: "client",
    name: "GMS",
    slug: "gms",
    status: "active",
  },
  role: "member",
  status: "active",
};

function warning(over: Record<string, unknown> = {}) {
  return {
    aerodrome: "TGPY",
    cancel_reason: null,
    cancel_text: null,
    cancelled_at: null,
    cancelled_by: null,
    cancelled_by_name: null,
    checked_at: null,
    checked_by: null,
    checked_by_name: null,
    created_at: "2026-12-10T14:00:00Z",
    drafted_by: "alice",
    drafted_by_name: null,
    gust_kt: null,
    id: "w1",
    issued_at: null,
    issued_by: null,
    issued_by_name: null,
    kind: "aerodrome",
    observed: false,
    phenomenon: "thunderstorm",
    remarks: null,
    revision: 3,
    runway: null,
    sequence: null,
    status: "draft",
    text: "TGPY AD WRNG 1 VALID 101430/101630 TS",
    transmissions: [],
    trend: "no_change",
    valid_from: "2026-12-10T14:30:00Z",
    valid_to: "2099-12-10T16:30:00Z",
    wind_direction_deg: null,
    wind_speed_kt: null,
    ...over,
  };
}

const LIST = "http://localhost/api/v1/aviationmet/org/warnings";

/** A list endpoint that honours the `status` and `active` filters like the API. */
function serve(
  rows: Record<string, unknown>[],
  seen?: (org: string | null) => void
) {
  return http.get(LIST, ({ request }) => {
    seen?.(request.headers.get("x-barrels-organisation"));
    const url = new URL(request.url);
    const status = url.searchParams.get("status");
    const active = url.searchParams.get("active") === "true";
    const data = rows.filter((row) => {
      if (active) {
        const t = Date.now();
        return (
          row.status === "issued" &&
          Date.parse(String(row.valid_from)) <= t &&
          Date.parse(String(row.valid_to)) > t
        );
      }
      return status ? row.status === status : true;
    });
    return HttpResponse.json(page(data));
  });
}

function page(data: unknown[]) {
  return { count: data.length, data, page: 1, size: 50, total_pages: 1 };
}

let me = "bob";
let keys: string[] = [
  "aviationmet.warnings.read",
  "aviationmet.warnings.check",
  "aviationmet.warnings.issue",
  "aviationmet.warnings.cancel",
];
const server = setupServer(
  http.get("http://localhost/api/v1/aviationmet/org/access/me", () =>
    HttpResponse.json({ permission_keys: keys })
  ),
  http.get("http://localhost/api/v1/organisations/mine", () =>
    HttpResponse.json([ORG])
  ),
  http.get("http://localhost/api/v1/auth/users/me", () =>
    HttpResponse.json({
      email: "b@example.test",
      id: me,
      is_superuser: false,
      permission_keys: [],
      username: "bob",
    })
  )
);

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  server.resetHandlers();
  keys = [
    "aviationmet.warnings.read",
    "aviationmet.warnings.check",
    "aviationmet.warnings.issue",
    "aviationmet.warnings.cancel",
  ];
});
afterAll(() => server.close());

function renderDesk() {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <WarningsDesk />
    </QueryClientProvider>
  );
}

describe("WarningsDesk states", () => {
  it("shows loading, then the empty state", async () => {
    server.use(serve([]));
    renderDesk();
    expect(screen.getByRole("status")).toBeTruthy();
    expect(await screen.findByText("No warnings in force")).toBeTruthy();
    expect(screen.getByText("No recent warnings")).toBeTruthy();
  });

  it("explains a 403 in words", async () => {
    server.use(
      http.get("http://localhost/api/v1/aviationmet/org/warnings", () =>
        HttpResponse.json({ detail: "no" }, { status: 403 })
      )
    );
    renderDesk();
    expect(await screen.findByText(RE_1)).toBeTruthy();
  });

  it("shows an error with a retry", async () => {
    server.use(
      http.get("http://localhost/api/v1/aviationmet/org/warnings", () =>
        HttpResponse.json({ detail: "boom" }, { status: 500 })
      )
    );
    renderDesk();
    expect(await screen.findByText(RE_2)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("splits in force from recent, with a countdown, and sends the organisation header", async () => {
    let header: string | null = null;
    const soon = new Date(Date.now() + 90 * 60_000).toISOString();
    server.use(
      serve(
        [
          warning({ id: "a", status: "issued", valid_to: soon }),
          warning({ id: "b", status: "cancelled" }),
        ],
        (org) => {
          header = org;
        }
      )
    );
    renderDesk();
    expect(await screen.findByText(RE_3)).toBeTruthy();
    expect(screen.getByText("Cancelled")).toBeTruthy();
    expect(header).toBe("org1");
  });

  it("shows an issued warning whose validity starts later, once", async () => {
    server.use(
      serve([
        warning({
          id: "f",
          status: "issued",
          valid_from: "2098-12-10T14:30:00Z",
          valid_to: "2098-12-10T16:30:00Z",
        }),
      ])
    );
    renderDesk();
    const section = await screen.findByRole("region", {
      name: "Issued, not yet valid",
    });
    expect(within(section).getAllByText(RE_4)).toHaveLength(1);
    expect(within(section).getByText(RE_STARTS)).toBeTruthy();
    expect(screen.getAllByText(RE_4)).toHaveLength(1);
  });

  it("lists drafts waiting for a check in their own section", async () => {
    server.use(serve([warning({ id: "d", status: "draft" })]));
    renderDesk();
    const section = await screen.findByRole("region", {
      name: "Waiting for a check or issue",
    });
    expect(within(section).getByText(RE_4)).toBeTruthy();
    const recent = screen.getByRole("region", { name: "Recent" });
    expect(within(recent).queryByText(RE_4)).toBeNull();
  });

  it("says when more warnings exist than are shown", async () => {
    server.use(
      http.get(LIST, () =>
        HttpResponse.json({ ...page([warning({ id: "a" })]), count: 80 })
      )
    );
    renderDesk();
    expect((await screen.findAllByText(RE_MORE)).length).toBeGreaterThan(0);
  });

  it("does not show the first organisation's rows after switching", async () => {
    const orgs: (string | null)[] = [];
    server.use(
      http.get("http://localhost/api/v1/organisations/mine", () =>
        HttpResponse.json([
          ORG,
          {
            ...ORG,
            membership_id: "m2",
            organisation: { ...ORG.organisation, id: "org2", name: "Other" },
          },
        ])
      ),
      http.get(LIST, ({ request }) => {
        const org = request.headers.get("x-barrels-organisation");
        orgs.push(org);
        const row =
          org === "org2"
            ? warning({ aerodrome: "TGZZ", id: "z", status: "cancelled" })
            : warning({ aerodrome: "TGPY", id: "a", status: "cancelled" });
        return HttpResponse.json(page([row]));
      })
    );
    renderDesk();
    expect((await screen.findAllByText(RE_4)).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Organisation"), {
      target: { value: "org2" },
    });
    expect((await screen.findAllByText(RE_TGZZ)).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(RE_4)).toHaveLength(0);
    expect(orgs).toContain("org2");
  });

  it("opens in the GAA for a person who belongs to several", async () => {
    const club = { ...ORG.organisation, id: "club", name: "A", slug: "a" };
    const gaa = { ...ORG.organisation, id: "gaa", name: "GAA", slug: "gaa" };
    const asked = new Set<string | null>();
    server.use(
      http.get("http://localhost/api/v1/organisations/mine", () =>
        HttpResponse.json([
          { ...ORG, organisation: club },
          { ...ORG, organisation: gaa },
        ])
      ),
      serve([], (org) => asked.add(org))
    );
    renderDesk();
    expect(await screen.findByLabelText("Organisation")).toHaveValue("gaa");
    expect(await screen.findByText("No warnings in force")).toBeInTheDocument();
    expect(asked).toEqual(new Set(["gaa"]));
  });

  it("brings an opened warning into view when it stands below the screen", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const place = vi.spyOn(Element.prototype, "getBoundingClientRect");
    server.use(
      serve([warning()]),
      http.get(`${LIST}/w1`, () => HttpResponse.json(warning()))
    );
    try {
      for (const [top, times] of [
        [1256, 1],
        [181, 0],
      ] as const) {
        scroll.mockClear();
        place.mockReturnValue({ top } as DOMRect);
        renderDesk();
        fireEvent.click(await screen.findByRole("button", { name: RE_4 }));
        await screen.findByRole("region", { name: "Warning detail" });
        expect(scroll).toHaveBeenCalledTimes(times);
        cleanup();
      }
    } finally {
      place.mockRestore();
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("lets a user whose first organisation refuses them switch to one that allows them", async () => {
    server.use(
      http.get("http://localhost/api/v1/organisations/mine", () =>
        HttpResponse.json([
          ORG,
          {
            ...ORG,
            membership_id: "m2",
            organisation: { ...ORG.organisation, id: "org2", name: "Other" },
          },
        ])
      ),
      http.get(LIST, ({ request }) =>
        request.headers.get("x-barrels-organisation") === "org2"
          ? HttpResponse.json(
              page([
                warning({ aerodrome: "TGZZ", id: "z", status: "cancelled" }),
              ])
            )
          : HttpResponse.json({ detail: "no" }, { status: 403 })
      )
    );
    renderDesk();
    expect(await screen.findByText(RE_1)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Organisation"), {
      target: { value: "org2" },
    });
    expect((await screen.findAllByText(RE_TGZZ)).length).toBeGreaterThan(0);
    expect(screen.queryByText(RE_1)).toBeNull();
  });

  it("explains a failed access read and brings the actions back on retry", async () => {
    let fail = true;
    server.use(
      serve([]),
      http.get("http://localhost/api/v1/aviationmet/org/access/me", () =>
        fail
          ? HttpResponse.json({ detail: "boom" }, { status: 500 })
          : HttpResponse.json({ permission_keys: keys })
      )
    );
    renderDesk();
    expect(await screen.findByText(RE_ACCESS_FAILED)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.queryByText(RE_ACCESS_FAILED)).toBeNull()
    );
    expect(
      screen.getByRole("button", { name: "Draft a warning" })
    ).toBeTruthy();
  });

  it("explains an identity failure without signing the user out", async () => {
    server.use(
      serve([]),
      http.get("http://localhost/api/v1/auth/users/me", () =>
        HttpResponse.json({ detail: "no" }, { status: 401 })
      )
    );
    renderDesk();
    expect(await screen.findByText(RE_WHO)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Draft a warning" })
    ).toBeTruthy();
  });
});

describe("WarningsDesk check and issue", () => {
  function open(status: string, extra: Record<string, unknown> = {}) {
    const detail = warning({ status, ...extra });
    server.use(
      serve([detail]),
      http.get("http://localhost/api/v1/aviationmet/org/warnings/w1", () =>
        HttpResponse.json(detail)
      )
    );
  }

  it("blocks the drafter from checking and Issue until checked", async () => {
    me = "alice";
    open("draft");
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    const check = await screen.findByRole("button", { name: "Check" });
    expect((check as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(RE_5)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Issue" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it("blocks the checker from issuing, with the reason", async () => {
    me = "bob";
    open("checked", { checked_at: "2026-12-10T14:10:00Z", checked_by: "bob" });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    await screen.findByRole("button", { name: "Issue" });
    expect(
      (screen.getByRole("button", { name: "Issue" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(screen.getByText(RE_6)).toBeTruthy();
  });

  it("sends the revision read and shows a 409 in words with a reload", async () => {
    me = "bob";
    open("draft");
    let body: unknown = null;
    server.use(
      http.post(
        "http://localhost/api/v1/aviationmet/org/warnings/w1/check",
        async ({ request }) => {
          body = await request.json();
          return HttpResponse.json({ detail: "changed" }, { status: 409 });
        }
      )
    );
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    fireEvent.click(await screen.findByRole("button", { name: "Check" }));
    expect(await screen.findByText(RE_7)).toBeTruthy();
    expect(body).toEqual({ revision: 3 });
    expect(
      screen.getByRole("button", { name: "Reload this warning" })
    ).toBeTruthy();
  });

  it("cancels with a reason and refuses unsafe text", async () => {
    me = "bob";
    open("issued", { issued_by: "bob" });
    let body: unknown = null;
    server.use(
      http.post(
        "http://localhost/api/v1/aviationmet/org/warnings/w1/cancel",
        async ({ request }) => {
          body = await request.json();
          return HttpResponse.json(warning({ status: "cancelled" }));
        }
      )
    );
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    const reason = await screen.findByLabelText("Cancel reason");
    fireEvent.change(reason, { target: { value: "a=b" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel warning" }));
    expect(await screen.findByText(RE_8)).toBeTruthy();
    expect(body).toBeNull();
    fireEvent.change(reason, { target: { value: "Storm moved away." } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel warning" }));
    // The reason is valid, but nothing is sent until it is confirmed.
    const dialog = await screen.findByRole("alertdialog");
    expect(body).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Keep warning" })
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(body).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel warning" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirm cancel" })
    );
    await waitFor(() => expect(body).toEqual({ reason: "Storm moved away." }));
  });

  it("hides Issue and Cancel from a user without the issue key", async () => {
    keys = ["aviationmet.warnings.read", "aviationmet.warnings.check"];
    me = "carol";
    open("checked", { checked_by: "bob" });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    expect(await screen.findByRole("button", { name: "Check" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Issue" })).toBeNull();
    cleanup();
    open("issued", { issued_by: "bob" });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    await screen.findByText("Transmission log");
    expect(screen.queryByLabelText("Cancel reason")).toBeNull();
  });

  it("shows Cancel to a cancel-only holder and not to an issue-only holder", async () => {
    me = "carol";
    keys = ["aviationmet.warnings.read", "aviationmet.warnings.issue"];
    open("issued", { issued_by: "bob" });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    await screen.findByText("Transmission log");
    expect(screen.queryByLabelText("Cancel reason")).toBeNull();
    cleanup();
    keys = ["aviationmet.warnings.read", "aviationmet.warnings.cancel"];
    open("issued", { issued_by: "bob" });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    expect(await screen.findByLabelText("Cancel reason")).toBeTruthy();
  });

  it("hides Check from a user without the check key", async () => {
    keys = ["aviationmet.warnings.read", "aviationmet.warnings.issue"];
    me = "carol";
    open("checked", { checked_by: "bob" });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    expect(await screen.findByRole("button", { name: "Issue" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check" })).toBeNull();
  });

  it("hides Issue and Cancel while access is unknown", async () => {
    server.use(
      http.get("http://localhost/api/v1/aviationmet/org/access/me", () =>
        HttpResponse.json({ detail: "no" }, { status: 500 })
      )
    );
    open("issued", { issued_by: "bob" });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    await screen.findByText("Transmission log");
    expect(screen.queryByLabelText("Cancel reason")).toBeNull();
  });

  it("shows the transmission log in words", async () => {
    me = "bob";
    open("issued", {
      transmissions: [
        {
          action: "issue",
          channel: "aftn",
          detail: null,
          id: "t1",
          result: "queued",
          sent_at: "2026-12-10T14:31:00Z",
        },
        {
          action: "issue",
          channel: "email",
          detail: "no route",
          id: "t2",
          result: "failed",
          sent_at: "2026-12-10T14:31:00Z",
        },
      ],
    });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    expect(await screen.findByText(RE_9)).toBeTruthy();
    expect(screen.getByText(RE_10)).toBeTruthy();
  });

  it("shows the timeline of a cancelled warning", async () => {
    me = "bob";
    open("cancelled", {
      cancel_reason: "Storm moved away.",
      cancelled_at: "2026-12-10T15:00:00Z",
      cancelled_by: "bob",
      checked_at: "2026-12-10T14:10:00Z",
      checked_by: "carol",
      checked_by_name: "Carol Dean",
      issued_at: "2026-12-10T14:20:00Z",
      issued_by: "alice",
    });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    const detail = await screen.findByRole("region", {
      name: "Warning detail",
    });
    expect(within(detail).getByText(RE_TIMELINE_CANCEL)).toBeTruthy();
    expect(within(detail).getByText(RE_DRAFTED)).toBeTruthy();
    expect(within(detail).getByText(RE_CHECKED)).toBeTruthy();
    expect(within(detail).getByText(RE_ISSUED)).toBeTruthy();
  });

  it("shows the timeline of an expired warning", async () => {
    me = "bob";
    open("expired", {
      issued_at: "2026-12-10T14:20:00Z",
      issued_by: "alice",
      valid_to: "2026-12-10T16:30:00Z",
    });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    const detail = await screen.findByRole("region", {
      name: "Warning detail",
    });
    expect(within(detail).getByText(RE_VALIDITY_ENDED)).toBeTruthy();
    expect(within(detail).getByText(RE_ISSUED)).toBeTruthy();
  });

  it("turns Check and Issue off, with a reason, once validity has ended", async () => {
    me = "bob";
    open("draft", { valid_to: "2026-12-10T10:00:00Z" });
    renderDesk();
    fireEvent.click(await screen.findByText(RE_4));
    const detail = await screen.findByRole("region", {
      name: "Warning detail",
    });
    expect(
      (
        within(detail).getByRole("button", {
          name: "Check",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        within(detail).getByRole("button", {
          name: "Issue",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(within(detail).getAllByText(RE_ENDED).length).toBeGreaterThan(0);
  });
});
