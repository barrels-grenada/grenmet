// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VanApp } from "@/components/van-app";
import { BUSINESS_STORAGE_KEY, SESSION_STORAGE_KEY } from "@/lib/session";
import { finishSlide } from "@/test/sheet";
import { countCalls, json, loginBody, routeFetch } from "@/test/van-fetch";

vi.mock("@/env", () => ({
  env: {
    SITE_URL: "https://salesbus.barrels.gd",
    API_URL: "https://api.example.test",
    AUTH_URL: "https://auth.example.test",
  },
}));

const BASE = "/api/v1/commerce/org/salesbus";
const ORGS = "GET /api/v1/commerce/me/organisations";
const PRODUCTS = "GET /api/v1/commerce/org/products";
const ROUTES = `GET ${BASE}/routes`;
const CREATE_ROUTE = `POST ${BASE}/routes`;
const RUNS = `GET ${BASE}/runs`;
const START = `POST ${BASE}/runs`;
const REFRESH = "POST /api/v1/auth/sessions/refresh";
const REDEEM = "POST /api/v1/auth/apps/salesbus/handoff/redeem";
const PENDING_KEY = "barrels:sign-in:pending";
const RE_HAS_CODE = /code=/u;

const RE_HARBOUR_DISTRIBUTORS = /Harbour Distributors/u;
const RE_SWITCH = /switch business/u;
const RE_CORNER_SHOP = /^Corner Shop/u;
const RE_BAY_MART = /^Bay Mart/u;
const RE_HILL_SHOP = /^Hill Shop/u;
const RE_ALREADY_SAVED_BY_SOMEONE_ELSE = /already saved by someone else/u;
const RE_NO_ROUTES_YET = /No routes yet/u;
const RE_STOPS_ONE_PER_LINE = /Stops, one per line/u;
const RE_SIGN_IN_WAITS = /No connection\. Sign-in waits/u;
const RE_TYPED_EARLIER = /What you typed earlier/u;
const RE_NOT_FINISHED = /1 not finished for .* Signing out deletes it\./u;
const RE_KEPT = /is kept on this phone/u;
const RE_VAN_MOVE = /East run/u;

const SHOP = {
  id: "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d",
  name: "Harbour Distributors",
  role: "owner",
};
const MILK = "9f1e2d3c-4b5a-4698-8a7b-6c5d4e3f2a1b";
const RUN_ID = "3d5f7a9b-2e4c-4b6d-8f1a-0c2e4a6b8d1f";
const ROUTE_ID = "4e6a8b1c-3f5d-4c7e-9a2b-1d3f5a7c9e2a";
const STOPS = ["Corner Shop", "Bay Mart", "Hill Shop"].map((label, index) => ({
  id: `5f7a9b2c-4a6e-4d8f-8b3c-2e4a6b8d0f1${index}`,
  position: index + 1,
  label,
  contact_id: null,
}));
const ROUTE = {
  id: ROUTE_ID,
  name: "North run",
  stops: STOPS,
  created_at: "2026-12-01T00:00:00Z",
};
const RUN = {
  id: RUN_ID,
  route_id: ROUTE_ID,
  route_name: "North run",
  run_date: "2026-12-05",
  driver_user_id: null,
  started_at: "2026-12-05T13:00:00Z",
  stops: STOPS,
  visited_stop_ids: [],
};
const PRODUCT_PAGE = {
  data: [
    {
      id: MILK,
      name: "Milk 1L",
      base_unit: "each",
      zero_rated: false,
      favourite_position: null,
      current_price: {
        id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
        product_id: MILK,
        amount_minor: 1250,
        currency: "XCD",
        effective_from: "2026-12-01T00:00:00Z",
        created_at: "2026-12-01T00:00:00Z",
      },
      created_at: "2026-12-01T00:00:00Z",
    },
  ],
  count: 1,
  page: 1,
  size: 100,
};

function page<T>(data: T[]) {
  return { data, count: data.length, page: 1, size: 100 };
}

function visitFrom(body: Record<string, unknown>) {
  const lines =
    (body.lines as
      | { quantity: number; unit_price_minor: number }[]
      | undefined) ?? [];
  return {
    id: body.id,
    run_id: RUN_ID,
    stop_id: body.stop_id,
    outcome: body.outcome,
    arrived_at: body.arrived_at,
    lines: lines.map((line) => ({
      ...line,
      unit_id: null,
      units_per_unit: 1,
      line_total_minor: line.quantity * line.unit_price_minor,
    })),
    cash_collected_minor: body.cash_collected_minor ?? null,
    note: body.note ?? null,
    skip_reason: body.skip_reason ?? null,
    recorded_by: null,
    created_at: "2026-12-05T14:00:00Z",
  };
}

function signInAlready() {
  window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
  window.localStorage.setItem(BUSINESS_STORAGE_KEY, SHOP.id);
}

const SIGNED_IN_ROUTES = {
  [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
  [ORGS]: () => json(200, [SHOP]),
  [PRODUCTS]: () => json(200, PRODUCT_PAGE),
  [ROUTES]: () => json(200, page([ROUTE])),
};

beforeEach(() => {
  window.dispatchEvent(
    new PageTransitionEvent("pageshow", { persisted: true })
  );
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

/** A sign-in attempt waiting for its return, as startSignIn leaves it. */
function pendingAttempt(
  state = "state-value-0123456789",
  verifier = "v".repeat(43)
) {
  window.sessionStorage.setItem(
    PENDING_KEY,
    JSON.stringify({ state, verifier })
  );
  return { state, verifier };
}

function comeBackWith(query: string) {
  window.history.replaceState(null, "", `/${query}`);
}

describe("Salesbus sign-in at auth.barrels.gd", () => {
  it("shows one button, no form, and sends the browser to auth with a challenge", async () => {
    const spy = routeFetch({});
    const navigate = vi.fn();
    render(<VanApp navigate={navigate} />);
    expect(
      await screen.findByRole("heading", { name: "Sign in to Salesbus" })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send code" })).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with Barrels" })
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));

    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe("https://auth.example.test");
    expect(url.pathname).toBe("/continue");
    expect(url.searchParams.get("app")).toBe("salesbus");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toHaveLength(43);
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${window.location.origin}/`
    );
    const stored = JSON.parse(
      window.sessionStorage.getItem(PENDING_KEY) ?? "{}"
    );
    expect(url.searchParams.get("state")).toBe(stored.state);
    expect(url.toString()).not.toContain(stored.verifier);
    // Nothing is called and nothing durable is stored before the return.
    expect(spy).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect("indexedDB" in window).toBe(false);
  });

  it("redeems the code with the verifier, cleans the address first and keeps the session token in localStorage", async () => {
    const { state, verifier } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    let addressWhenRedeeming = "";
    let redeemBody: Record<string, unknown> = {};
    routeFetch({
      [REDEEM]: async (request) => {
        addressWhenRedeeming = window.location.search;
        redeemBody = (await request.json()) as Record<string, unknown>;
        return json(200, loginBody({ sessionToken: "s-9" }));
      },
      [ORGS]: () => json(200, [SHOP]),
      [PRODUCTS]: () => json(200, PRODUCT_PAGE),
      [ROUTES]: () => json(200, page([ROUTE])),
      [RUNS]: () => json(200, page([])),
    });
    render(<VanApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: RE_HARBOUR_DISTRIBUTORS })
    );
    expect(await screen.findByText("North run")).toBeInTheDocument();

    expect(addressWhenRedeeming).toBe("");
    expect(window.location.search).toBe("");
    expect(window.location.href).not.toMatch(RE_HAS_CODE);
    expect(redeemBody).toEqual({
      code: "one-use-code-0123456789",
      code_verifier: verifier,
      redirect_uri: `${window.location.origin}/`,
      state,
    });
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-9");
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
    expect("indexedDB" in window).toBe(false);
  });

  it("redeems once under StrictMode", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    const spy = routeFetch({
      [REDEEM]: () => json(200, loginBody({ sessionToken: "s-9" })),
      [ORGS]: () => json(200, [SHOP]),
    });
    render(
      <StrictMode>
        <VanApp />
      </StrictMode>
    );
    await screen.findByRole("button", { name: RE_HARBOUR_DISTRIBUTORS });
    expect(countCalls(spy, REDEEM)).toBe(1);
  });

  it("refuses a return whose state does not match, without calling the API, and still cleans the address", async () => {
    pendingAttempt();
    comeBackWith("?code=one-use-code-0123456789&state=someone-elses-state-01");
    const spy = routeFetch({});
    render(<VanApp />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "That sign-in did not finish"
    );
    expect(spy).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.getItem(PENDING_KEY)).toBeNull();
  });

  it("refuses a return with no sign-in under way (a pasted or replayed link)", async () => {
    comeBackWith("?code=one-use-code-0123456789&state=anything-0123456789ab");
    const spy = routeFetch({});
    render(<VanApp />);
    await screen.findByRole("heading", { name: "Sign in to Salesbus" });
    expect(spy).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });

  it("treats an error return as not signed in and cleans the address", async () => {
    pendingAttempt();
    comeBackWith("?error=access_denied&state=state-value-0123456789");
    const spy = routeFetch({});
    render(<VanApp />);
    await screen.findByRole("heading", { name: "Sign in to Salesbus" });
    expect(spy).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });

  it("goes back to sign-in with a plain sentence when the code was refused", async () => {
    const { state } = pendingAttempt();
    comeBackWith(`?code=one-use-code-0123456789&state=${state}`);
    routeFetch({ [REDEEM]: () => json(400, { detail: "expired" }) });
    render(<VanApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "did not finish or has expired"
    );
    expect(window.localStorage.length).toBe(0);
    expect(
      screen.getByRole("button", { name: "Sign in with Barrels" })
    ).toBeInTheDocument();
  });

  it("sends Sign out on to auth.barrels.gd, which can end the Barrels account session on this phone", async () => {
    signInAlready();
    routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([])),
      "POST /api/v1/auth/sessions/logout": () => json(200, {}),
    });
    const navigate = vi.fn();
    render(<VanApp navigate={navigate} />);
    await screen.findByText("North run");
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    finishSlide();
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin).toBe("https://auth.example.test");
    expect(url.pathname).toBe("/signed-out");
    expect(url.searchParams.get("app")).toBe("salesbus");
    expect(url.searchParams.get("device")).toBe("1");
    // The app's own session is already gone, and the next sign-in is flagged.
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem("salesbus.fresh-sign-in")).toBe("1");
  });

  it("scrubs a return from the address even when sessionStorage is unavailable", async () => {
    comeBackWith("?code=one-use-code-0123456789&state=x");
    const spy = routeFetch({});
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<VanApp />);
    await screen.findByRole("heading", { name: "Sign in to Salesbus" });
    expect(window.location.search).toBe("");
    expect(spy).not.toHaveBeenCalled();
  });

  it("asks auth for a fresh credential after Sign out when offline, then goes back to normal", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    signInAlready();
    routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([])),
      "POST /api/v1/auth/sessions/logout": () => json(200, {}),
    });
    const navigate = vi.fn();
    render(<VanApp navigate={navigate} />);
    await screen.findByText("North run");
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    finishSlide();
    const signIn = await screen.findByRole("button", {
      name: "Sign in with Barrels",
    });
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(signIn).toBeEnabled());
    fireEvent.click(signIn);
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.searchParams.get("prompt")).toBe("login");
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();

    // The return signs in and clears the flag.
    const attempt = JSON.parse(
      window.sessionStorage.getItem(PENDING_KEY) ?? "{}"
    );
    cleanup();
    comeBackWith(`?code=one-use-code-0123456789&state=${attempt.state}`);
    routeFetch({
      [REDEEM]: () => json(200, loginBody({ sessionToken: "s-9" })),
      [ORGS]: () => json(200, [SHOP]),
    });
    render(<VanApp />);
    await screen.findByRole("button", { name: RE_HARBOUR_DISTRIBUTORS });
    expect(window.localStorage.getItem("salesbus.fresh-sign-in")).toBeNull();
  });

  it("ignores a pasted code or error while signed in, keeps the session and cleans the address", async () => {
    signInAlready();
    for (const query of [
      "?code=pasted-code-0123456789&state=x",
      "?error=access_denied",
    ]) {
      comeBackWith(query);
      const spy = routeFetch({
        ...SIGNED_IN_ROUTES,
        [RUNS]: () => json(200, page([])),
      });
      render(<VanApp />);
      expect(await screen.findByText("North run")).toBeInTheDocument();
      expect(window.location.search).toBe("");
      expect(countCalls(spy, REDEEM)).toBe(0);
      expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).not.toBeNull();
      cleanup();
    }
  });

  it("keeps a stored session across a restart and never calls the old email-code routes", async () => {
    signInAlready();
    const spy = routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([])),
    });
    render(<VanApp />);
    expect(await screen.findByText("North run")).toBeInTheDocument();
    for (const [request] of spy.mock.calls) {
      expect(new URL(request.url).pathname).not.toContain("email-code");
    }
  });
});

describe("Salesbus day", () => {
  it("waits for recorded visits before showing the route or an editable stop", async () => {
    signInAlready();
    const response = Promise.withResolvers<Response>();
    const spy = routeFetch({
      ...ON_THE_ROAD,
      [`GET ${BASE}/runs/${RUN_ID}/visits`]: () => response.promise,
    });
    render(<VanApp />);
    await waitFor(() =>
      expect(countCalls(spy, `GET ${BASE}/runs/${RUN_ID}/visits`)).toBe(1)
    );
    expect(screen.queryByRole("button", { name: RE_CORNER_SHOP })).toBeNull();
    expect(screen.getByText("Loading your routes…")).toBeInTheDocument();
    response.resolve(json(200, []));
    expect(
      await screen.findByRole("button", { name: "Open Corner Shop" })
    ).toBeInTheDocument();
  });

  it("opens other routes even when one run has started, and stays there on reconnect", async () => {
    signInAlready();
    const otherRoute = {
      ...ROUTE,
      id: "4e6a8b1c-3f5d-4c7e-9a2b-1d3f5a7c9e2b",
      name: "East run",
    };
    const otherRun = {
      ...RUN,
      id: "3d5f7a9b-2e4c-4b6d-8f1a-0c2e4a6b8d20",
      route_id: otherRoute.id,
      route_name: otherRoute.name,
    };
    const spy = routeFetch({
      ...ON_THE_ROAD,
      [ROUTES]: () => json(200, page([ROUTE, otherRoute])),
      [START]: () => json(201, otherRun),
      [`GET ${BASE}/runs/${otherRun.id}/visits`]: () => json(200, []),
    });
    render(<VanApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Other routes" })
    );
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(countCalls(spy, ROUTES)).toBe(2));
    fireEvent.click(
      await screen.findByRole("button", { name: "Start today's run" })
    );
    expect(
      await screen.findByRole("heading", { name: RE_VAN_MOVE })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Other routes" }));
    expect(
      screen.getAllByRole("button", { name: "Open today's run" })
    ).toHaveLength(2);
  });

  it("completes three stops and shows the end-of-day totals the API returns", async () => {
    signInAlready();
    const visits: Record<string, unknown>[] = [];
    let started = false;
    const spy = routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page(started ? [RUN] : [])),
      [START]: () => {
        started = true;
        return json(201, RUN);
      },
      [`GET ${BASE}/runs/${RUN_ID}/visits`]: () =>
        json(200, visits.map(visitFrom)),
      [`POST ${BASE}/runs/${RUN_ID}/visits`]: async (request) => {
        const body = (await request.json()) as Record<string, unknown>;
        visits.push(body);
        return json(201, visitFrom(body));
      },
      [`GET ${BASE}/runs/${RUN_ID}/summary`]: () =>
        json(200, {
          run_id: RUN_ID,
          run_date: "2026-12-05",
          currency: "XCD",
          stops_total: 3,
          visited_count: 2,
          skipped_count: 1,
          sales_total_minor: 3750,
          cash_collected_minor: 3000,
          products: [
            {
              product_id: MILK,
              product_name: "Milk 1L",
              base_quantity: 3,
              amount_minor: 3750,
            },
          ],
        }),
    });
    render(<VanApp />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Start today's run" })
    );
    // Stop 1: two milks, cash 25.
    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    const more = screen.getByRole("button", { name: "One more Milk 1L" });
    fireEvent.click(more);
    fireEvent.click(more);
    fireEvent.change(screen.getByLabelText("Cash taken (XCD)"), {
      target: { value: "25" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));
    // Stop 2: one milk, cash 5.
    fireEvent.click(await screen.findByRole("button", { name: RE_BAY_MART }));
    fireEvent.click(screen.getByRole("button", { name: "One more Milk 1L" }));
    fireEvent.change(screen.getByLabelText("Cash taken (XCD)"), {
      target: { value: "5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));
    // Stop 3: skipped.
    fireEvent.click(await screen.findByRole("button", { name: RE_HILL_SHOP }));
    fireEvent.click(screen.getByRole("button", { name: "Skip stop" }));
    fireEvent.change(screen.getByLabelText("Why is this stop skipped?"), {
      target: { value: "shut" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm skip" }));

    const corner = await screen.findByRole("button", { name: RE_CORNER_SHOP });
    await waitFor(() =>
      expect(within(corner).getByText("Done")).toBeInTheDocument()
    );
    expect(
      within(screen.getByRole("button", { name: RE_HILL_SHOP })).getByText(
        "Skipped"
      )
    ).toBeInTheDocument();
    expect(countCalls(spy, `POST ${BASE}/runs/${RUN_ID}/visits`)).toBe(3);

    fireEvent.click(
      screen.getByRole("button", { name: "See the day's totals" })
    );
    // The page shows the server's numbers (the heading button is the same name).
    expect(
      await screen.findByText("XCD 37.50", { selector: "dd" })
    ).toBeInTheDocument();
    expect(screen.getByText("XCD 30.00")).toBeInTheDocument();
    expect(screen.getByText("Milk 1L × 3")).toBeInTheDocument();
    expect(visits[0]).toMatchObject({
      outcome: "visited",
      cash_collected_minor: 2500,
      lines: [{ product_id: MILK, quantity: 2, unit_price_minor: 1250 }],
    });
  });

  it("records a stop once when Save is tapped twice, and keeps the id for a retry", async () => {
    signInAlready();
    const bodies: Record<string, unknown>[] = [];
    const gate: { open: (() => void) | null } = { open: null };
    routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([RUN])),
      [`GET ${BASE}/runs/${RUN_ID}/visits`]: () => json(200, []),
      [`POST ${BASE}/runs/${RUN_ID}/visits`]: async (request) => {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        if (bodies.length === 1) {
          // The first send never answers until released: the person taps again.
          await new Promise<void>((resolve) => {
            gate.open = resolve;
          });
          return json(201, visitFrom(body));
        }
        return json(201, visitFrom(body));
      },
    });
    render(<VanApp />);

    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    fireEvent.change(screen.getByLabelText("Cash taken (XCD)"), {
      target: { value: "10" },
    });
    const save = screen.getByRole("button", { name: "Save stop" });
    fireEvent.click(save);
    fireEvent.click(save);
    fireEvent.click(save);

    await waitFor(() => expect(bodies).toHaveLength(1));
    gate.open?.();
    await within(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    ).findByText("Done");
    expect(bodies).toHaveLength(1);
  });

  it("keeps the entries and resends the same visit id after a lost connection", async () => {
    signInAlready();
    const ids: unknown[] = [];
    let attempts = 0;
    routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([RUN])),
      [`GET ${BASE}/runs/${RUN_ID}/visits`]: () => json(200, []),
      [`POST ${BASE}/runs/${RUN_ID}/visits`]: async (request) => {
        const body = (await request.json()) as Record<string, unknown>;
        ids.push(body.id);
        attempts += 1;
        if (attempts === 1) {
          throw new TypeError("Failed to fetch");
        }
        return json(201, visitFrom(body));
      },
    });
    render(<VanApp />);

    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    fireEvent.change(screen.getByLabelText("Cash taken (XCD)"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));

    expect(
      await screen.findByText("No connection. Check the signal and try again.")
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Cash taken (XCD)")).toHaveValue("10");
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));

    await within(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    ).findByText("Done");
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it("says a stop was already recorded when the server answers 409", async () => {
    signInAlready();
    routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([RUN])),
      [`GET ${BASE}/runs/${RUN_ID}/visits`]: () => json(200, []),
      [`POST ${BASE}/runs/${RUN_ID}/visits`]: () =>
        json(409, { detail: "already" }),
    });
    render(<VanApp />);

    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    fireEvent.change(screen.getByLabelText("Cash taken (XCD)"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));

    expect(
      await screen.findByText(RE_ALREADY_SAVED_BY_SOMEONE_ELSE)
    ).toBeInTheDocument();
  });

  it("refuses an empty stop before calling the server", async () => {
    signInAlready();
    const spy = routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([RUN])),
      [`GET ${BASE}/runs/${RUN_ID}/visits`]: () => json(200, []),
    });
    render(<VanApp />);

    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Add a product or the cash taken"
    );
    expect(countCalls(spy, `POST ${BASE}/runs/${RUN_ID}/visits`)).toBe(0);
  });
});

describe("Salesbus empty, error and offline states", () => {
  it("says so when there are no routes", async () => {
    signInAlready();
    routeFetch({
      ...SIGNED_IN_ROUTES,
      [ROUTES]: () => json(200, page([])),
      [RUNS]: () => json(200, page([])),
    });
    render(<VanApp />);

    expect(await screen.findByText(RE_NO_ROUTES_YET)).toBeInTheDocument();
  });

  it("shows a failed load with a way to try again", async () => {
    signInAlready();
    let fail = true;
    routeFetch({
      ...SIGNED_IN_ROUTES,
      [ROUTES]: () =>
        fail ? json(500, { detail: "x" }) : json(200, page([ROUTE])),
      [RUNS]: () => json(200, page([])),
    });
    render(<VanApp />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Something went wrong"
    );
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("North run")).toBeInTheDocument();
  });

  it("shows a banner while the device is offline", async () => {
    window.localStorage.clear();
    routeFetch({});
    render(<VanApp />);
    await screen.findByRole("heading", { name: "Sign in to Salesbus" });

    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    window.dispatchEvent(new Event("offline"));

    expect(await screen.findByText(RE_SIGN_IN_WAITS)).toBeInTheDocument();
    // The sign-in site would open as the browser's own error page.
    expect(
      screen.getByRole("button", { name: "Sign in with Barrels" })
    ).toBeDisabled();
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await waitFor(() =>
      expect(screen.queryByText(RE_SIGN_IN_WAITS)).toBeNull()
    );
  });

  it("adds a route once even when Add route is pressed twice", async () => {
    signInAlready();
    const keys: (string | null)[] = [];
    routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([])),
      [CREATE_ROUTE]: async (request) => {
        keys.push(request.headers.get("Idempotency-Key"));
        await new Promise((resolve) => setTimeout(resolve, 20));
        return json(201, {
          ...ROUTE,
          id: "6a8b1c2d-4f6e-4d9f-8c3d-3e5f7a9b1c2d",
          name: "East run",
        });
      },
    });
    render(<VanApp />);

    fireEvent.click(await screen.findByRole("button", { name: "Routes" }));
    fireEvent.change(screen.getByLabelText("Route name"), {
      target: { value: "East run" },
    });
    fireEvent.change(screen.getByLabelText(RE_STOPS_ONE_PER_LINE), {
      target: { value: "Pier\nMarket" },
    });
    const add = screen.getByRole("button", { name: "Add route" });
    fireEvent.click(add);
    fireEvent.click(add);

    expect(await screen.findByText("East run")).toBeInTheDocument();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toBeTruthy();
  });

  it("shows one route when a retry replays a create already in the list", async () => {
    signInAlready();
    const keys: (string | null)[] = [];
    const created = { ...ROUTE, name: "East run" };
    routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([])),
      [ROUTES]: () => json(200, page(keys.length > 0 ? [created] : [])),
      [CREATE_ROUTE]: (request) => {
        keys.push(request.headers.get("Idempotency-Key"));
        if (keys.length === 1) {
          throw new TypeError("Failed to fetch");
        }
        return json(200, created);
      },
    });
    const openRoutes = async () => {
      render(<VanApp />);
      fireEvent.click(await screen.findByRole("button", { name: "Routes" }));
    };
    await openRoutes();
    fireEvent.change(screen.getByLabelText("Route name"), {
      target: { value: "East run" },
    });
    fireEvent.change(screen.getByLabelText(RE_STOPS_ONE_PER_LINE), {
      target: { value: "Pier" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add route" }));
    await screen.findByText("No connection. Check the signal and try again.");

    cleanup();
    await openRoutes();
    await screen.findByText("East run");
    expect(screen.getByLabelText("Route name")).toHaveValue("East run");
    fireEvent.click(screen.getByRole("button", { name: "Add route" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Route name")).toHaveValue("")
    );
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(screen.getAllByText("East run")).toHaveLength(1);
  });
});

describe("Salesbus start-up", () => {
  it("refreshes a saved session once when React runs the start-up twice", async () => {
    signInAlready();
    const spy = routeFetch({
      ...SIGNED_IN_ROUTES,
      [RUNS]: () => json(200, page([])),
    });
    // StrictMode runs effects twice in development; two sessions would send the
    // same token twice, which the server treats as a replay (#3047).
    render(
      <StrictMode>
        <VanApp />
      </StrictMode>
    );

    await waitFor(() => expect(countCalls(spy, ROUTES)).toBeGreaterThan(0));
    expect(countCalls(spy, REFRESH)).toBe(1);
  });
});

/** Today's run is open and no stop is recorded yet. */
const ON_THE_ROAD = {
  ...SIGNED_IN_ROUTES,
  [RUNS]: () => json(200, page([RUN])),
  [`GET ${BASE}/runs/${RUN_ID}/visits`]: () => json(200, []),
};

describe("Salesbus without internet", () => {
  const cash = () => screen.getByLabelText("Cash taken (XCD)");
  const openCornerShop = async () =>
    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
  const typeCash = (value: string) =>
    fireEvent.change(cash(), { target: { value } });

  it("keeps a line after a failed save when the product leaves the catalogue", async () => {
    signInAlready();
    const milk = PRODUCT_PAGE.data[0];
    if (!milk) {
      throw new Error("The catalogue needs milk");
    }
    const others = Array.from({ length: 99 }, (_, index) => ({
      ...milk,
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      name: `Juice ${String(index).padStart(2, "0")}`,
      current_price: null,
    }));
    let products = page([...others, milk]);
    const save = vi.fn(async (request: Request) => {
      const visit = await request.json();
      if (save.mock.calls.length === 1) {
        throw new TypeError("Failed to fetch");
      }
      return json(201, visitFrom(visit));
    });
    const calls = {
      ...ON_THE_ROAD,
      [PRODUCTS]: () => json(200, products),
      [`POST ${BASE}/runs/${RUN_ID}/visits`]: save,
    };
    routeFetch(calls);
    render(<VanApp />);
    await openCornerShop();
    fireEvent.click(screen.getByRole("button", { name: "One more Milk 1L" }));
    typeCash("10");
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));
    await screen.findByText("No connection. Check the signal and try again.");

    cleanup();
    products = {
      ...page([
        { ...milk, name: "Apples", id: "00000000-0000-4000-8000-000000000100" },
        ...others,
      ]),
      count: 101,
    };
    render(<VanApp />);
    await openCornerShop();
    expect(screen.getByRole("button", { name: "Save stop" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("before saving");
    expect(screen.getByText("Milk 1L, quantity 1")).toBeVisible();
    expect(cash()).toHaveValue("10");
    expect(save).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove Milk 1L" }));
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  });

  it("locks the stop while saving and keeps the entries on refusal", async () => {
    signInAlready();
    const reply = Promise.withResolvers<Response>();
    const save = vi.fn(() => reply.promise);
    routeFetch({
      ...ON_THE_ROAD,
      [`POST ${BASE}/runs/${RUN_ID}/visits`]: save,
    });
    render(<VanApp />);
    await openCornerShop();
    typeCash("10");
    fireEvent.click(screen.getByRole("button", { name: "Back to stops" }));
    await openCornerShop();
    const more = screen.getByRole("button", { name: "One more Milk 1L" });
    fireEvent.click(more);
    fireEvent.click(
      screen.getByRole("button", {
        name: "12.50 each, change the price of Milk 1L",
      })
    );
    const price = screen.getByLabelText("Price of Milk 1L (XCD)");
    const note = screen.getByLabelText("Note, if needed");
    const restart = screen.getByRole("button", { name: "Start again" });
    fireEvent.change(price, { target: { value: "11" } });
    fireEvent.change(note, { target: { value: "Paid at the door" } });
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    for (const field of [more, price, note, cash(), restart]) {
      expect(field).toBeDisabled();
    }

    reply.resolve(json(422, { detail: "Refused" }));
    await screen.findByRole("alert");
    for (const field of [more, price, note, cash(), restart]) {
      expect(field).toBeEnabled();
    }
    expect(price).toHaveValue("11");
    expect(note).toHaveValue("Paid at the door");
    expect(cash()).toHaveValue("10");
    expect(screen.getByText("XCD 11.00")).toBeVisible();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("defers catalogue reads on reconnect while a wide stop has typed entries", async () => {
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: vi.fn(),
      matches: true,
      removeEventListener: vi.fn(),
    }));
    signInAlready();
    const spy = routeFetch(ON_THE_ROAD);
    render(<VanApp />);
    await screen.findByRole("heading", { name: "Corner Shop" });
    typeCash("10");
    await act(() => {
      window.dispatchEvent(new Event("online"));
      return Promise.resolve();
    });
    expect(countCalls(spy, PRODUCTS)).toBe(1);
    expect(cash()).toHaveValue("10");
    fireEvent.click(screen.getByRole("button", { name: RE_BAY_MART }));
    await waitFor(() => expect(countCalls(spy, PRODUCTS)).toBe(2));
    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    expect(await screen.findByLabelText("Cash taken (XCD)")).toHaveValue("10");
  });

  it("refreshes Today after Grenada midnight and keeps the dated stop draft", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T03:59:00Z"));
    try {
      signInAlready();
      const dates: (string | null)[] = [];
      let savedVisit: Record<string, unknown> | undefined;
      const save = vi.fn(async (request: Request) => {
        const visit = await request.json();
        savedVisit = visit;
        return json(201, visitFrom(visit));
      });
      const catalogueRead = Promise.withResolvers<Response>();
      let holdCatalogue = false;
      routeFetch({
        ...ON_THE_ROAD,
        [PRODUCTS]: () =>
          holdCatalogue ? catalogueRead.promise : json(200, PRODUCT_PAGE),
        [RUNS]: (request) => {
          const date = new URL(request.url).searchParams.get("run_date");
          dates.push(date);
          return json(200, page(date === RUN.run_date ? [RUN] : []));
        },
        [`POST ${BASE}/runs/${RUN_ID}/visits`]: save,
      });
      render(<VanApp />);
      await openCornerShop();
      const online = vi
        .spyOn(navigator, "onLine", "get")
        .mockReturnValue(false);
      window.dispatchEvent(new Event("offline"));
      typeCash("10");

      vi.setSystemTime(new Date("2026-12-06T04:01:00Z"));
      holdCatalogue = true;
      online.mockReturnValue(true);
      window.dispatchEvent(new Event("online"));
      await waitFor(() => expect(dates).toEqual(["2026-12-05", "2026-12-06"]));
      expect(
        await screen.findByRole("button", { name: "Start today's run" })
      ).toBeVisible();
      expect(screen.queryByRole("button", { name: "Save stop" })).toBeNull();
      expect(save).not.toHaveBeenCalled();

      cleanup();
      holdCatalogue = false;
      catalogueRead.resolve(json(200, PRODUCT_PAGE));
      render(<VanApp />);
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Review Corner Shop from 2026-12-05",
        })
      );
      expect(cash()).toHaveValue("10");
      fireEvent.click(screen.getByRole("button", { name: "Save stop" }));
      await screen.findByRole("button", { name: "Start today's run" });
      expect(savedVisit).toMatchObject({
        arrived_at: "2026-12-06T03:59:00.000Z",
        cash_collected_minor: 1000,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so instead of the stops, and opens them once there is an answer", async () => {
    signInAlready();
    let answers = false;
    routeFetch({
      ...ON_THE_ROAD,
      [ROUTES]: () => {
        if (!answers) {
          throw new TypeError("Failed to fetch");
        }
        return json(200, page([ROUTE]));
      },
    });
    render(<VanApp />);
    await screen.findByRole("heading", { name: "No answer from Barrels" });
    expect(screen.queryByText(RE_CORNER_SHOP)).toBeNull();
    answers = true;
    window.dispatchEvent(new Event("online"));
    await screen.findByRole("button", { name: RE_CORNER_SHOP });
  });

  it("keeps a typed stop through a restart and sends it as the same visit", async () => {
    signInAlready();
    const ids: unknown[] = [];
    const calls = {
      ...ON_THE_ROAD,
      [`POST ${BASE}/runs/${RUN_ID}/visits`]: async (request: Request) => {
        const visit = await request.json();
        ids.push(visit.id);
        if (ids.length === 1) {
          throw new TypeError("Failed to fetch");
        }
        return json(201, visitFrom(visit));
      },
    };
    routeFetch(calls);
    render(<VanApp />);
    await openCornerShop();
    typeCash("10");
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));
    await screen.findByText("No connection. Check the signal and try again.");

    cleanup();
    routeFetch(calls);
    render(<VanApp />);
    await openCornerShop();
    screen.getByText(RE_TYPED_EARLIER);
    expect(cash()).toHaveValue("10");
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));
    await waitFor(() => expect(ids).toHaveLength(2));
    expect(ids[1]).toBe(ids[0]);
    await screen.findByRole("button", { name: RE_CORNER_SHOP });
    expect(Object.keys(window.localStorage).join()).not.toContain("draft");
  });

  it("shows the old and current prices when a stop comes back", async () => {
    signInAlready();
    routeFetch(ON_THE_ROAD);
    render(<VanApp />);
    await openCornerShop();
    fireEvent.click(screen.getByRole("button", { name: "One more Milk 1L" }));
    typeCash("12.50");
    cleanup();
    const [milk] = PRODUCT_PAGE.data;
    routeFetch({
      ...ON_THE_ROAD,
      [PRODUCTS]: () =>
        json(
          200,
          page([
            {
              ...milk,
              current_price: { ...milk?.current_price, amount_minor: 1500 },
            },
          ])
        ),
    });
    render(<VanApp />);
    await openCornerShop();
    expect(
      screen.getByText(
        "Milk 1L changed from XCD 12.50 to XCD 15.00. Check the price before saving."
      )
    ).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "12.50 each, change the price of Milk 1L",
      })
    ).toBeVisible();
    expect(cash()).toHaveValue("12.50");
  });

  it("restores the whole stop and clears every entry on Start again", async () => {
    signInAlready();
    routeFetch(ON_THE_ROAD);
    render(<VanApp />);
    await openCornerShop();
    const note = () => screen.getByLabelText("Note, if needed");
    fireEvent.change(note(), { target: { value: "Leave it by the door" } });
    fireEvent.click(screen.getByRole("button", { name: "One more Milk 1L" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "12.50 each, change the price of Milk 1L",
      })
    );
    const price = screen.getByLabelText("Price of Milk 1L (XCD)");
    fireEvent.change(price, { target: { value: "11" } });
    fireEvent.blur(price);
    typeCash("10");
    fireEvent.click(screen.getByRole("button", { name: "Back to stops" }));
    await openCornerShop();
    const restored = screen.getByRole("status");
    expect(restored).toHaveTextContent(RE_TYPED_EARLIER);
    expect(cash()).toHaveValue("10");
    expect(note()).toHaveValue("Leave it by the door");
    expect(screen.getByText("XCD 11.00")).toBeVisible();
    fireEvent.click(
      within(restored).getByRole("button", { name: "Start again" })
    );
    expect(cash()).toHaveValue("");
    expect(note()).toHaveValue("");
    expect(screen.getByText("XCD 0.00")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "12.50 each, change the price of Milk 1L",
      })
    ).toBeVisible();
    expect(screen.queryByText(RE_TYPED_EARLIER)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to stops" }));
    await openCornerShop();
    expect(screen.queryByRole("button", { name: "Start again" })).toBeNull();
  });

  it("asks before a sign-out that deletes typed work, then deletes it", async () => {
    signInAlready();
    routeFetch({
      ...ON_THE_ROAD,
      "POST /api/v1/auth/sessions/logout": () => json(200, {}),
    });
    const go = vi
      .spyOn(window.history, "go")
      .mockImplementation(() => undefined);
    const navigate = vi.fn((_url: string) => {
      go.mockClear();
    });
    render(<VanApp navigate={navigate} />);
    await openCornerShop();
    typeCash("10");
    fireEvent.click(screen.getByRole("button", { name: "Back to stops" }));
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    finishSlide();
    screen.getByText(RE_NOT_FINISHED);
    expect(navigate).not.toHaveBeenCalled();
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(1));
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out and delete it" })
    );
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    await new Promise<void>((resolve) => setTimeout(resolve));
    expect(go).not.toHaveBeenCalled();
    expect(Object.keys(window.localStorage).join()).not.toContain("draft");
  });

  it("says that typed work is kept when it opens without an answer", async () => {
    signInAlready();
    routeFetch(ON_THE_ROAD);
    render(<VanApp />);
    await openCornerShop();
    typeCash("10");
    cleanup();
    routeFetch({
      [REFRESH]: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    render(<VanApp />);
    await screen.findByText(RE_KEPT);
  });
});

describe("a stop on the route", () => {
  const CORNER = RUN.stops[0]?.id ?? "";
  const RECORDED = {
    ...ON_THE_ROAD,
    [`GET ${BASE}/runs/${RUN_ID}/visits`]: () =>
      json(200, [
        visitFrom({
          id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e",
          stop_id: CORNER,
          outcome: "visited",
          arrived_at: "2026-12-05T13:10:00Z",
          lines: [{ product_id: MILK, quantity: 2, unit_price_minor: 1250 }],
          cash_collected_minor: 2000,
        }),
      ]),
  };

  it("shows what was recorded, and offers the next stop", async () => {
    signInAlready();
    routeFetch(RECORDED);
    render(<VanApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    expect(screen.getByText("2 × Milk 1L")).toBeInTheDocument();
    expect(screen.getByText("XCD 20.00")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save stop" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to stops" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Bay Mart" }));
    screen.getByText("Stop 2 of 3");
  });

  it("changes a price in place, and keeps its box open while it is no amount", async () => {
    signInAlready();
    routeFetch(ON_THE_ROAD);
    render(<VanApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "12.50 each, change the price of Milk 1L",
      })
    );
    const box = screen.getByLabelText("Price of Milk 1L (XCD)");
    expect(box).toHaveFocus();
    expect(box).toHaveAttribute("inputmode", "decimal");
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.blur(box);
    expect(screen.getByLabelText("Price of Milk 1L (XCD)")).toBe(box);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "wrong" } });
    fireEvent.blur(box);
    expect(screen.getByLabelText("Price of Milk 1L (XCD)")).toBe(box);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: "11" } });
    fireEvent.blur(box);
    screen.getByRole("button", {
      name: "11 each, change the price of Milk 1L",
    });
  });

  it("stands beside the route where there is room, the next one first", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      addEventListener: vi.fn(),
      matches: true,
      media,
      removeEventListener: vi.fn(),
    }));
    signInAlready();
    routeFetch(RECORDED);
    render(<VanApp />);
    await screen.findByRole("heading", { name: "Bay Mart" });
    // Both are on the page, and there is nothing to go back from.
    screen.getByRole("button", { name: RE_CORNER_SHOP });
    expect(screen.queryByRole("button", { name: "Back to stops" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Cash taken (XCD)"), {
      target: { value: "10" },
    });
    // Another stop and back: what was typed is still there.
    fireEvent.click(screen.getByRole("button", { name: RE_HILL_SHOP }));
    expect(screen.getByLabelText("Cash taken (XCD)")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: RE_BAY_MART }));
    expect(screen.getByLabelText("Cash taken (XCD)")).toHaveValue("10");
  });

  it("replaces the right-hand totals with the server's new summary after Save", async () => {
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: vi.fn(),
      matches: true,
      removeEventListener: vi.fn(),
    }));
    signInAlready();
    let saved = false;
    const summary = Promise.withResolvers<Response>();
    routeFetch({
      ...ON_THE_ROAD,
      [`POST ${BASE}/runs/${RUN_ID}/visits`]: async (request) => {
        const body = (await request.json()) as Record<string, unknown>;
        saved = true;
        return json(201, visitFrom(body));
      },
      [`GET ${BASE}/runs/${RUN_ID}/summary`]: () =>
        saved
          ? summary.promise
          : json(200, {
              run_id: RUN_ID,
              run_date: RUN.run_date,
              currency: "XCD",
              stops_total: 3,
              visited_count: 0,
              skipped_count: 0,
              sales_total_minor: 0,
              cash_collected_minor: 0,
              products: [],
            }),
    });
    render(<VanApp />);
    const totals = within(
      await screen.findByRole("complementary", { name: "Today so far" })
    );
    expect(await totals.findAllByText("0.00")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "One more Milk 1L" }));
    fireEvent.click(screen.getByRole("button", { name: "Save stop" }));
    await screen.findByRole("heading", { name: "Bay Mart" });
    expect(totals.queryByText("0.00")).toBeNull();
    expect(totals.getByText("The totals are not in yet.")).toBeVisible();
    summary.resolve(
      json(200, {
        run_id: RUN_ID,
        run_date: RUN.run_date,
        currency: "XCD",
        stops_total: 3,
        visited_count: 1,
        skipped_count: 0,
        sales_total_minor: 1800,
        cash_collected_minor: 900,
        products: [],
      })
    );
    expect(await totals.findByText("18.00")).toBeVisible();
    expect(totals.getByText("9.00")).toBeVisible();
  });

  it("keeps the automatically opened stop and its form as the tablet narrows", async () => {
    const media = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal("matchMedia", () => media);
    signInAlready();
    routeFetch(RECORDED);
    render(<VanApp />);
    await screen.findByRole("heading", { name: "Bay Mart" });
    const cash = screen.getByLabelText("Cash taken (XCD)");
    fireEvent.change(cash, { target: { value: "10" } });
    media.matches = false;
    act(() => {
      media.dispatchEvent(new Event("change"));
    });
    await screen.findByRole("button", { name: "Back to stops" });
    expect(screen.getByText("Stop 2 of 3")).toBeVisible();
    expect(screen.getByLabelText("Cash taken (XCD)")).toBe(cash);
    expect(cash).toHaveValue("10");
  });

  it("does not carry a skip validation message into the sale", async () => {
    signInAlready();
    routeFetch(ON_THE_ROAD);
    render(<VanApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    fireEvent.click(screen.getByRole("button", { name: "Skip stop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm skip" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Say why the stop was skipped."
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Save stop" })).toBeVisible();
  });
});

describe("the phone's Back in Salesbus", () => {
  const back = () => window.history.back();

  it("goes from the reason to the stop, and from the stop to the stops", async () => {
    signInAlready();
    routeFetch(ON_THE_ROAD);
    render(<VanApp />);
    fireEvent.click(
      await screen.findByRole("button", { name: RE_CORNER_SHOP })
    );
    fireEvent.click(screen.getByRole("button", { name: "Skip stop" }));
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(2));
    back();
    await screen.findByRole("button", { name: "Save stop" });
    back();
    await screen.findByRole("button", { name: RE_CORNER_SHOP });
    await waitFor(() => expect(window.history.state?.pwaStep ?? 0).toBe(0));
  });

  it("goes from another tab to Today, and from the businesses to the open one", async () => {
    signInAlready();
    routeFetch(ON_THE_ROAD);
    render(<VanApp />);
    fireEvent.click(await screen.findByRole("button", { name: "Routes" }));
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(1));
    back();
    await screen.findByRole("button", { name: RE_CORNER_SHOP });
    fireEvent.click(screen.getByRole("button", { name: RE_SWITCH }));
    await screen.findByRole("heading", { name: "Choose a business" });
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(1));
    back();
    await screen.findByRole("button", { name: RE_CORNER_SHOP });
  });
});
