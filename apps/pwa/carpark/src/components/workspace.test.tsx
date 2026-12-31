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
import { countCalls, json, loginBody, routeFetch } from "@/test/product-fetch";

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
const REFRESH = "POST /api/v1/auth/sessions/refresh";
const RECORD = `POST ${PARKS}/${PARK_ID}/fullness`;
const RE_TOO_OLD = /Last recorded: full, 3 hours ago/u;
const RE_ASK_MANAGER = /Ask the person who manages parking/u;
const RE_DIGITS = /number of spaces in digits/u;
const RE_SPACES = /Number of spaces/u;
const RE_OUT_OF_DATE = /may be out of date/u;
const HOUR_S = 3600;
const MINUTE_MS = 60_000;

function park(overrides: Partial<CarparkStaffView> = {}): CarparkStaffView {
  return {
    age_seconds: 0,
    id: PARK_ID,
    in_use: true,
    is_current: true,
    is_public: false,
    level: "spaces",
    name: "Public car park",
    place: "North-east of the terminal",
    recorded_at: "2027-01-20T18:00:00Z",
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
    [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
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
  vi.restoreAllMocks();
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
    expect(sent).toEqual([{ level: "full", revision: 3 }]);
  });

  it("goes back to the last saved answer when a tap is not saved", async () => {
    open({
      [LIST]: () => json(200, list([park()])),
      [RECORD]: () =>
        json(409, { detail: "This car park is not in use", code: "conflict" }),
    });
    fireEvent.click(await level("Full"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not saved. This car park is not in use."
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
              age_seconds: 3 * HOUR_S,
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

describe("when a tap or a signal is lost", () => {
  it("asks the server again after a lost answer, and shows what it holds", async () => {
    let saved = park({ recorded_at: "2027-01-20T18:00:00Z" });
    let lose: (() => void) | undefined;
    open({
      [LIST]: () => json(200, list([saved])),
      [RECORD]: () => {
        saved = park({
          level: "full",
          recorded_at: "2027-01-20T18:06:00Z",
        });
        return new Promise<Response>((_, reject) => {
          lose = () => reject(new TypeError("Failed to fetch"));
        });
      },
    });
    fireEvent.click(await level("Full"));
    await waitFor(() => expect(lose).toBeDefined());
    lose?.();
    await waitFor(async () =>
      expect(await level("Full")).toHaveAttribute("aria-pressed", "true")
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps a later change when the answer to an earlier tap comes after it", async () => {
    let saved = park();
    let answerTap: (() => void) | undefined;
    let asked = 0;
    open({
      [LIST]: () => {
        asked += 1;
        return json(200, list([saved], true));
      },
      [RECORD]: () => {
        const answer = json(
          201,
          park({ level: "full", recorded_at: "2027-01-20T18:06:00Z" })
        );
        return new Promise<Response>((resolve) => {
          answerTap = () => resolve(answer);
        });
      },
      [CHANGE]: () => {
        saved = park({
          level: null,
          name: "Staff car park",
          recorded_at: null,
          revision: 4,
        });
        return json(200, saved);
      },
    });
    fireEvent.click(await level("Full"));
    await waitFor(() => expect(answerTap).toBeDefined());
    fireEvent.click(await level("Change Public car park"));
    fireEvent.click(await level("Save"));
    await screen.findByText("Staff car park");
    await waitFor(() => expect(asked).toBe(2));
    answerTap?.();
    // The late answer is not shown, and the list is asked for once more.
    await waitFor(() => expect(asked).toBe(3));
    expect(screen.queryByText("Public car park")).not.toBeInTheDocument();
    // By its text: the page stays hidden from roles while the form slides away.
    expect(screen.getByText("Full")).toHaveAttribute("aria-pressed", "false");
    expect(
      await screen.findByText("Nothing recorded yet.")
    ).toBeInTheDocument();
  });

  it("takes the list away when the server refuses it for certain", async () => {
    let asked = 0;
    open({
      [LIST]: () => {
        asked += 1;
        return asked === 1 ? json(200, list([park()])) : json(403, {});
      },
    });
    await level("Spaces");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your role does not allow this."
    );
    expect(
      screen.queryByRole("heading", { name: "Public car park" })
    ).not.toBeInTheDocument();
  });

  it("asks again once the last tap is done when an earlier one failed", async () => {
    const other = "0d9f5a3e-7c21-4b68-9e14-6a2b8c4d1f30";
    const parks = [park(), park({ id: other, name: "Staff car park" })];
    let asked = 0;
    let finish: ((response: Response) => void) | undefined;
    const second = park({ id: other, level: "full", name: "Staff car park" });
    open({
      [LIST]: () => {
        asked += 1;
        return json(200, list(parks));
      },
      [RECORD]: () => json(409, { detail: "This car park is not in use" }),
      [`POST ${PARKS}/${other}/fullness`]: () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    });
    const buttons = await screen.findAllByRole("button", { name: "Full" });
    fireEvent.click(buttons[1] as HTMLElement);
    fireEvent.click(buttons[0] as HTMLElement);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(asked).toBe(1);
    parks[0] = park({ in_use: false });
    parks[1] = second;
    finish?.(json(201, second));
    expect(await screen.findByText("Not in use.")).toBeInTheDocument();
    expect(asked).toBe(2);
  });

  it("shows the new name, and why, when the car park was renamed before the tap", async () => {
    const sent: unknown[] = [];
    let held = park({ name: "North", revision: 1 });
    open({
      [LIST]: () => json(200, list([held])),
      [RECORD]: async (request) => {
        sent.push(await request.json());
        if (sent.length > 1) {
          held = { ...held, level: "full" };
          return json(201, held);
        }
        held = park({
          level: null,
          name: "South",
          recorded_at: null,
          revision: 2,
        });
        return json(409, { detail: "This car park was changed just now" });
      },
    });
    fireEvent.click(await level("Full"));
    expect(
      await screen.findByRole("heading", { name: "South" })
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Not saved. This car park was changed just now."
    );
    expect(await level("Full")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(await level("Full"));
    await waitFor(() =>
      expect(sent).toEqual([
        { level: "full", revision: 1 },
        { level: "full", revision: 2 },
      ])
    );
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    );
  });

  it("drops a tap that waited while the phone slept, and reads the list again", async () => {
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    let renewals = 0;
    let wake: (() => void) | undefined;
    let held = park();
    const spy = open({
      [LIST]: () => json(200, list([held])),
      [RECORD]: () => json(201, park({ level: "spaces" })),
      [REFRESH]: async () => {
        renewals += 1;
        if (renewals > 1) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        return json(200, loginBody({ sessionToken: `s-${renewals + 1}` }));
      },
    });
    const button = await level("Spaces");
    clock += 20 * MINUTE_MS; // The access token has ended, so the tap renews first.
    fireEvent.click(button);
    await waitFor(() => expect(wake).toBeDefined());
    clock += 10 * MINUTE_MS;
    held = park({ level: "closed", recorded_at: "2027-01-20T18:09:00Z" });
    wake?.();
    await waitFor(async () =>
      expect(await level("Closed")).toHaveAttribute("aria-pressed", "true")
    );
    expect(countCalls(spy, RECORD)).toBe(0);
    expect(countCalls(spy, LIST)).toBe(2);
  });

  it.each([
    { late: 0, sent: 2, words: "in time" },
    { late: 10, sent: 1, words: "too late" },
  ])(
    "tries a tap again after a renewal only when it is $words",
    async ({ late, sent }) => {
      let clock = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => clock);
      let tries = 0;
      const spy = open({
        [LIST]: () => json(200, list([park()])),
        [RECORD]: () => {
          tries += 1;
          clock += late * MINUTE_MS;
          return tries === 1
            ? json(401, { detail: "Ended" })
            : json(201, park({ level: "full" }));
        },
        [REFRESH]: () =>
          json(
            200,
            loginBody({
              accessToken: `access-${tries}`,
              sessionToken: `s-${tries + 2}`,
            })
          ),
      });
      fireEvent.click(await level("Full"));
      if (late) {
        expect(await screen.findByRole("alert")).toHaveTextContent(
          "This may not be saved. No connection."
        );
        await waitFor(() => expect(countCalls(spy, LIST)).toBe(2));
      } else {
        expect(
          await screen.findByText("Recorded just now.")
        ).toBeInTheDocument();
      }
      expect(countCalls(spy, RECORD)).toBe(sent);
    }
  );

  it("ends the refusal once the car park is in use again", async () => {
    let held = park({ revision: 1 });
    open({
      [LIST]: () => json(200, list([held])),
      [RECORD]: () => {
        held = park({ in_use: false, revision: 2 });
        return json(409, { detail: "This car park is not in use" });
      },
    });
    fireEvent.click(await level("Full"));
    expect(await screen.findByText("Not in use.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    held = park({ revision: 3 });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(await level("Full")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("lets a level of hours ago go before the new answer is there", async () => {
    let asked = 0;
    open({
      [LIST]: () => {
        asked += 1;
        return asked === 1
          ? json(200, list([park()]))
          : new Promise<Response>(() => undefined);
      },
    });
    expect(await level("Spaces")).toHaveAttribute("aria-pressed", "true");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * HOUR_S * 1000);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(await level("Spaces")).toHaveAttribute("aria-pressed", "false");
  });

  it("does not trust the phone's own clock", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * HOUR_S * 1000);
    open({ [LIST]: () => json(200, list([park({ age_seconds: 600 })])) });
    expect(
      await screen.findByText("Recorded 10 minutes ago.")
    ).toBeInTheDocument();
    expect(await level("Spaces")).toHaveAttribute("aria-pressed", "true");
  });

  it("lets go of a level after two hours, whatever the last answer said", async () => {
    open({
      [LIST]: () =>
        json(
          200,
          list([
            park({
              age_seconds: 2 * HOUR_S,
            }),
          ])
        ),
    });
    expect(await level("Spaces")).toHaveAttribute("aria-pressed", "false");
  });

  it("shows the level without buttons to a person who may only look", async () => {
    open({
      [LIST]: () => json(200, { ...list([park()]), can_record: false }),
    });
    expect(await screen.findByText("Spaces")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Full" })
    ).not.toBeInTheDocument();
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
        const added = park({
          level: null,
          name: "Staff",
          recorded_at: null,
          age_seconds: null,
        });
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

  it("shows a new car park even when the next list does not come", async () => {
    let asked = 0;
    open({
      [CREATE]: () => json(201, park({ name: "Staff" })),
      [LIST]: () => {
        asked += 1;
        return asked === 1 ? json(200, list([], true)) : json(503, {});
      },
    });
    fireEvent.click(await level("Add a car park"));
    const sheet = within(await screen.findByRole("dialog"));
    for (const label of ["Name", "Where it is"]) {
      fireEvent.change(sheet.getByLabelText(label), {
        target: { value: "Staff" },
      });
    }
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    // What is typed while it saves would be lost.
    expect(sheet.getByLabelText("Name")).toBeDisabled();
    expect(
      await screen.findByRole("heading", { hidden: true, name: "Staff" })
    ).toBeInTheDocument();
  });

  it("offers the typed count against a colleague's new name after a clash", async () => {
    const sent: unknown[] = [];
    let latest = park();
    open({
      [CHANGE]: async (request) => {
        sent.push(await request.json());
        if (sent.length === 2) {
          latest = { ...latest, space_count: 73, revision: 5 };
          return json(200, latest);
        }
        latest = park({ name: "Terminal car park", revision: 4 });
        return json(409, {
          code: "conflict",
          detail: "Somebody else changed this car park. Close this and open it",
        });
      },
      [LIST]: () => json(200, list([latest], true)),
    });
    fireEvent.click(await level("Change Public car park"));
    const sheet = within(await screen.findByRole("dialog"));
    fireEvent.change(sheet.getByLabelText(RE_SPACES), {
      target: { value: "73" },
    });
    fireEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(await sheet.findByRole("alert")).toHaveTextContent(
      "Somebody else changed this car park"
    );
    // The sheet hides the page behind it, and jsdom never finishes sliding it away.
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    fireEvent.click(
      await screen.findByRole("button", {
        hidden: true,
        name: "Change Terminal car park",
      })
    );
    const reopened = within(screen.getByRole("dialog"));
    expect(reopened.getByLabelText("Name")).toHaveValue("Terminal car park");
    fireEvent.click(
      reopened.getByRole("button", { name: "Review my changes" })
    );
    expect(reopened.getByLabelText("Name")).toHaveValue("Terminal car park");
    expect(reopened.getByLabelText(RE_SPACES)).toHaveValue("73");
    fireEvent.click(reopened.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]).toMatchObject({ revision: 3, space_count: 73 });
    expect(sent[1]).toMatchObject({
      name: "Terminal car park",
      revision: 4,
      space_count: 73,
    });
  });
});

describe("without internet, and with the phone's Back", () => {
  const name = () => screen.findByLabelText("Name");
  const addSheet = async () => {
    fireEvent.click(await level("Add a car park"));
    await screen.findByRole("dialog");
  };

  it("shows no car park at all when it never got an answer", async () => {
    open({
      [LIST]: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await screen.findByRole("heading", { name: "No answer from Barrels" });
    expect(screen.queryByText("Public car park")).toBeNull();
  });

  it("says the list may be old while there is no connection", async () => {
    open({ [LIST]: () => json(200, list([park()])) });
    await screen.findByRole("heading", { name: "Public car park" });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    window.dispatchEvent(new Event("offline"));
    expect(await screen.findByText(RE_OUT_OF_DATE)).toBeInTheDocument();
  });

  it("keeps a half-typed car park through a restart, until Start again", async () => {
    const routes = { [LIST]: () => json(200, list([], true)) };
    open(routes);
    await addSheet();
    fireEvent.change(await name(), { target: { value: "Staff" } });
    cleanup();
    open(routes);
    await addSheet();
    expect(await name()).toHaveValue("Staff");
    fireEvent.click(await level("Start again"));
    expect(await name()).toHaveValue("");
    expect(Object.keys(window.localStorage).join()).not.toContain("draft");
  });

  it("does not put a half-typed change over one that somebody saved since", async () => {
    let revision = 3;
    const routes = {
      [LIST]: () => json(200, list([park({ revision })], true)),
    };
    open(routes);
    fireEvent.click(await level("Change Public car park"));
    fireEvent.change(await name(), { target: { value: "Mine" } });
    cleanup();
    revision = 4;
    open(routes);
    fireEvent.click(await level("Change Public car park"));
    expect(await name()).toHaveValue("Public car park");
  });

  it("closes the sheet on Back and stays in the app", async () => {
    open({ [LIST]: () => json(200, list([], true)) });
    await addSheet();
    await waitFor(() => expect(window.history.state?.pwaStep).toBe(1));
    window.history.back();
    // jsdom never finishes sliding the sheet away.
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveAttribute("data-state", "closed")
    );
    expect(window.history.state?.pwaStep ?? 0).toBe(0);
  });
});
