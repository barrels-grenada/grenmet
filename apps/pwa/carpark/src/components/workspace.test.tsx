// @vitest-environment jsdom
import type { CarparkStaffView } from "@barrelsgd/api-client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProductApp } from "@/components/product-app";
import { BUSINESS_STORAGE_KEY, SESSION_STORAGE_KEY } from "@/lib/session";
import type { Routes } from "@/test/product-fetch";
import { json, loginBody, routeFetch } from "@/test/product-fetch";

vi.mock("@/env", () => ({
  env: {
    API_URL: "https://api.example.test",
    AUTH_URL: "https://auth.example.test",
    SITE_URL: "https://park.barrels.gd",
  },
}));

const BUSINESS = {
  id: "2c4e6a8b-1d3f-4a5b-9c7d-0e2f4a6b8c1d",
  name: "Harbour Airport",
  role: "member",
};
const PARK_ID = "6b1f0c9a-52d3-4c1e-8a77-3f4be0d9c215";
const PARKS = "/api/v1/carpark/org/car-parks";
const LIST = `GET ${PARKS}`;
const CREATE = `POST ${PARKS}`;
const CHANGE = `PUT ${PARKS}/${PARK_ID}`;
const RECORD = `POST ${PARKS}/${PARK_ID}/fullness`;
const RE_TOO_OLD = /Last recorded: full, 3 hours ago/u;
const RE_ASK_MANAGER = /Ask the person who manages parking/u;
const RE_DIGITS = /number of spaces in digits/u;
const RE_SPACES = /Number of spaces/u;
const RE_OUT_OF_DATE = /may be out of date/u;
const HOUR_MS = 3_600_000;

function park(overrides: Partial<CarparkStaffView> = {}): CarparkStaffView {
  return {
    id: PARK_ID,
    in_use: true,
    is_current: true,
    is_public: false,
    level: "spaces",
    name: "Public car park",
    place: "North-east of the terminal",
    recorded_at: new Date().toISOString(),
    revision: 3,
    space_count: 200,
    ...overrides,
  };
}

function list(car_parks: CarparkStaffView[], manager = false) {
  return {
    can_create: manager,
    can_record: true,
    can_update: manager,
    car_parks,
  };
}

function open(routes: Routes) {
  const spy = routeFetch({
    "GET /api/v1/carpark/me/organisations": () => json(200, [BUSINESS]),
    "POST /api/v1/auth/sessions/refresh": () =>
      json(200, loginBody({ sessionToken: "s-2" })),
    ...routes,
  });
  render(<ProductApp />);
  return spy;
}

const level = (name: string) => screen.findByRole("button", { name });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem(SESSION_STORAGE_KEY, "s-1");
  window.localStorage.setItem(BUSINESS_STORAGE_KEY, BUSINESS.id);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the car parks", () => {
  it("records how full a car park is with one tap", async () => {
    const sent: unknown[] = [];
    open({
      [LIST]: () => json(200, list([park()])),
      [RECORD]: async (request) => {
        sent.push(await request.json());
        return json(201, park({ level: "full" }));
      },
    });
    expect(await level("Spaces")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(await level("Full"));
    expect(await screen.findByText("Recorded just now.")).toBeInTheDocument();
    expect(await level("Full")).toHaveAttribute("aria-pressed", "true");
    expect(await level("Spaces")).toHaveAttribute("aria-pressed", "false");
    expect(sent).toEqual([{ level: "full" }]);
  });

  it("goes back to the last saved answer when a tap is not saved", async () => {
    open({
      [LIST]: () => json(200, list([park()])),
      [RECORD]: () =>
        json(409, { detail: "This car park is not in use", code: "conflict" }),
    });
    fireEvent.click(await level("Full"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not saved. This car park is not in use"
    );
    expect(await level("Spaces")).toHaveAttribute("aria-pressed", "true");
    expect(await level("Full")).toHaveAttribute("aria-pressed", "false");
  });

  it("does not let a list asked for earlier undo a tap", async () => {
    let answerOld: ((response: Response) => void) | undefined;
    let asked = 0;
    open({
      [LIST]: () => {
        asked += 1;
        return asked === 1
          ? json(200, list([park()]))
          : new Promise<Response>((resolve) => {
              answerOld = resolve;
            });
      },
      [RECORD]: () => json(201, park({ level: "full" })),
    });
    await level("Spaces");
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(answerOld).toBeDefined());
    fireEvent.click(await level("Full"));
    await screen.findByText("Recorded just now.");
    await act(async () => {
      answerOld?.(json(200, list([park()])));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await level("Full")).toHaveAttribute("aria-pressed", "true");
  });

  it("shows no button as pressed when the last record is too old", async () => {
    open({
      [LIST]: () =>
        json(
          200,
          list([
            park({
              is_current: false,
              level: "full",
              recorded_at: new Date(Date.now() - 3 * HOUR_MS).toISOString(),
            }),
          ])
        ),
    });
    expect(await screen.findByText(RE_TOO_OLD)).toBeInTheDocument();
    expect(await level("Full")).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the list on screen when a refresh fails", async () => {
    let asked = 0;
    open({
      [LIST]: () => {
        asked += 1;
        return asked === 2 ? json(503, {}) : json(200, list([park()]));
      },
    });
    await level("Spaces");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByText(RE_OUT_OF_DATE)).toBeInTheDocument();
    expect(await level("Spaces")).toBeInTheDocument();
    fireEvent.click(await level("Try again"));
    await waitFor(() =>
      expect(screen.queryByText(RE_OUT_OF_DATE)).not.toBeInTheDocument()
    );
  });
});

describe("managing car parks", () => {
  it("offers an attendant no way to add or change one", async () => {
    open({ [LIST]: () => json(200, list([])) });
    expect(await screen.findByText(RE_ASK_MANAGER)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add a car park" })
    ).not.toBeInTheDocument();
  });

  it("adds one that is not shown to the public unless asked", async () => {
    const sent: unknown[] = [];
    const parks: CarparkStaffView[] = [];
    open({
      [CREATE]: async (request) => {
        sent.push(await request.json());
        const added = park({ level: null, name: "Staff", recorded_at: null });
        parks.push(added);
        return json(201, added);
      },
      [LIST]: () => json(200, list(parks, true)),
    });
    fireEvent.click(await level("Add a car park"));
    const sheet = within(await screen.findByRole("dialog"));
    fireEvent.change(sheet.getByLabelText("Name"), {
      target: { value: " Staff " },
    });
    fireEvent.change(sheet.getByLabelText("Where it is"), {
      target: { value: "Behind the fire station" },
    });
    fireEvent.change(sheet.getByLabelText(RE_SPACES), {
      target: { value: "about 40" },
    });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(await sheet.findByText(RE_DIGITS)).toBeInTheDocument();
    fireEvent.change(sheet.getByLabelText(RE_SPACES), {
      target: { value: "" },
    });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    // Hidden from readers until the sheet has slid away, which jsdom never finishes.
    expect(
      await screen.findByRole("heading", {
        hidden: true,
        level: 2,
        name: "Staff",
      })
    ).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveAttribute("data-state", "closed");
    expect(sent).toEqual([
      {
        in_use: true,
        is_public: false,
        name: "Staff",
        place: "Behind the fire station",
        space_count: null,
      },
    ]);
  });

  it("sends the version it read, and keeps the form open on a clash", async () => {
    const sent: { revision?: number; is_public?: boolean }[] = [];
    open({
      [CHANGE]: async (request) => {
        sent.push(await request.json());
        return json(409, {
          code: "conflict",
          detail: "Somebody else changed this car park. Reload to see it",
        });
      },
      [LIST]: () => json(200, list([park()], true)),
    });
    fireEvent.click(await level("Change Public car park"));
    const sheet = within(await screen.findByRole("dialog"));
    fireEvent.click(sheet.getByLabelText("Show it on the public website"));
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(await sheet.findByRole("alert")).toHaveTextContent(
      "Somebody else changed this car park"
    );
    expect(sent[0]).toMatchObject({ is_public: true, revision: 3 });
  });
});
