import type { HandoverPage, HandoverPublic } from "@barrelsgd/api-client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  on: new Set<string>(),
  accept: vi.fn(),
  add: vi.fn(),
  catalogue: vi.fn(),
  handovers: vi.fn(),
  refill: vi.fn(),
  refresh: vi.fn(),
  remove: vi.fn(),
  replace: vi.fn(),
  write: vi.fn(),
}));
vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({
    email: "ann@example.test",
    full_name: "Ann",
    id: "account-ann",
  }),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/components/account-changed/own-page", () => ({
  ownPage: async (body: ReactNode) => body,
}));
vi.mock("@/lib/switched-on", () => ({ switchedOn: async () => mocks.on }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  useRouter: () => ({ refresh: mocks.refresh, replace: mocks.replace }),
}));
vi.mock("./actions", () => ({
  acceptHandover: mocks.accept,
  addHandoverCorrection: mocks.add,
  refill: mocks.refill,
  removeFromHandover: mocks.remove,
  writeHandover: mocks.write,
}));
vi.mock("../_components/home-loaders", () => ({
  loadAlerts: async () => ({ message: "no", ok: false }),
}));
vi.mock("../_components/shift-loaders", () => {
  const unread = async () => ({ message: "Not available.", ok: false });
  return {
    loadAerodromeWarnings: unread,
    loadHandovers: mocks.handovers,
    loadShiftCatalogue: mocks.catalogue,
    loadShiftMetar: async () => ({ data: null, ok: true }),
    loadShiftRecords: async () => ({
      observations: { data: [], ok: true },
      products: { data: [], ok: true },
      reports: { message: "Not available.", ok: false },
      tafIssueTime: "undecided",
      tafs: { message: "Not available.", ok: false },
    }),
  };
});

import { AccountChanged } from "@/components/account-changed/account-changed";
import { closeAccountChange } from "@/lib/page-account-client";
import { TEST_HOURS } from "@/lib/shift/shift-fixtures";
import Page from "./page";

const ANN = "account-ann";

const SIGN = "Sign and hand over";
const ACCEPT = "Sign and take over";
const MAY_CORRECT = /Correct it if it now says/u;
const TELL_THE_SHIFT = /tell the shift that is on duty/u;
const HAND_OVER = /^Hand over: Evening shift/u;
const HAND_OVER_MORNING = /^Hand over: Morning shift/u;
const EVENING_LINK = /^Evening shift/u;
const NO_HOURS = /^No handover can be written now\. The shift hours/u;
const DROPPED = /^No answer came/u;
const OLD_LINES = /so they were filled in again/u;
const NOT_READ = /could not be filled in again/u;
const CHOOSE = /Choose open or closed/u;
const STILL_OPEN = /^Is it still open/u;
const WRONG = /^What is wrong/u;
const REMOVED_BY =
  /^Words removed in 2 places .* by Example Admin, 24 Dec 15:00/u;
const ANOTHER = /^Night shift/u;
const CANNOT_UNDO = /cannot be undone/u;
const REMARK = /^What you agreed/u;
const NO_ROLE = /Signing one needs the role/u;
const NOT_COMPARED = /not compared with the records again/u;
const WEATHER = /^Weather: your note/u;

const NEWEST: HandoverPublic = {
  accepted_at: null,
  accepted_by_name: null,
  corrected_by_id: null,
  corrects_id: null,
  created_at: "2026-12-24T17:55:00Z",
  created_by_me: false,
  created_by_name: "Example Person",
  id: "avh_1",
  items: [
    {
      key: "avi_1",
      kind: "fault",
      opened_at: "2026-12-24T12:00:00Z",
      state: "open",
      text: "Anemometer reads zero",
      told: "instrument technician",
      update: null,
      updated_at: null,
    },
  ],
  lines: [],
  notes: [{ heading: "weather", text: "Haze from the east" }],
  period_from: "2026-12-24T09:45:00Z",
  period_to: "2026-12-24T18:00:00Z",
  remark: null,
  removals: [],
  corrections: [],
  shift_code: "M",
  shift_title: "Morning shift",
};

const CATALOGUE = [
  { code: "M", hours: TEST_HOURS.morning },
  { code: "E", hours: TEST_HOURS.evening },
  { code: "N", hours: TEST_HOURS.night },
].map(({ code, hours }) => ({
  code,
  end_time: hours.end,
  is_active: true,
  start_time: hours.start,
}));

const pageOf = (
  data: HandoverPublic[],
  can_write = true,
  can_remove = false
) => ({
  data: {
    can_remove,
    can_accept: can_write,
    can_write,
    count: data.length,
    data,
    page: 1,
    size: 21,
    total_pages: 1,
  } satisfies HandoverPage,
  ok: true,
});

const open = async (
  search: {
    correct?: string;
    open?: string;
    page?: string;
    shift?: string;
  } = {}
) => render(await Page({ searchParams: Promise.resolve(search) }));

beforeEach(() => {
  mocks.on = new Set(["met-shift-page"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  // 15:30 in Grenada, evening shift.
  vi.setSystemTime(new Date("2026-12-24T19:30:00Z"));
  mocks.handovers.mockResolvedValue(pageOf([NEWEST]));
  mocks.catalogue.mockResolvedValue({ data: CATALOGUE, ok: true });
  mocks.accept.mockResolvedValue({ ok: true });
  mocks.write.mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("lets the incoming person sign what the outgoing one wrote", async () => {
  mocks.handovers.mockResolvedValue(
    pageOf([
      {
        ...NEWEST,
        removals: [
          {
            places: 1,
            reason: "requested",
            removed_at: "2026-12-24T18:00:00Z",
            removed_by_name: "Example Admin",
          },
        ],
      },
    ])
  );
  await open();
  expect(screen.getByText("Haze from the east")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: ACCEPT }));
  await waitFor(() =>
    expect(mocks.accept).toHaveBeenCalledWith(ANN, "avh_1", "", 1)
  );
});

it("does not let an old page sign for the person who signed in since", async () => {
  render(<AccountChanged />);
  await open();
  mocks.accept.mockResolvedValue({
    error: "Not saved: another account is signed in now.",
    signedIn: { email: "ben@example.test", name: "Ben" },
  });
  fireEvent.click(screen.getByRole("button", { name: ACCEPT }));
  const dialog = await screen.findByRole("alertdialog", {
    name: "Not done: Ben is signed in now",
  });
  expect(dialog.textContent).toContain("Ann opened this page.");
  act(closeAccountChange);
});

it("never offers a person their own signature twice", async () => {
  mocks.handovers.mockResolvedValue(
    pageOf([{ ...NEWEST, created_by_me: true }])
  );
  await open();
  expect(screen.queryByRole("button", { name: ACCEPT })).toBeNull();
  expect(screen.getByText("Correct this handover")).toBeTruthy();
});

it("asks about every open fault before it can be signed", async () => {
  await open();
  expect(screen.getByRole("heading", { name: HAND_OVER })).toBeTruthy();
  const state = screen.getByLabelText<HTMLSelectElement>(STILL_OPEN);
  expect(state.value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: SIGN }));
  expect(screen.getByText(CHOOSE)).toBeTruthy();
  expect(mocks.write).not.toHaveBeenCalled();

  fireEvent.change(state, { target: { value: "closed" } });
  fireEvent.change(screen.getByLabelText(WEATHER), {
    target: { value: " Showers after dark " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add a fault" }));
  fireEvent.change(screen.getByLabelText(WRONG), {
    target: { value: "Ceilometer window dirty" },
  });
  fireEvent.click(screen.getByRole("button", { name: SIGN }));
  await waitFor(() =>
    expect(mocks.write).toHaveBeenCalledWith(
      ANN,
      expect.objectContaining({
        carried: [{ key: "avi_1", state: "closed", update: null }],
        correction: false,
        new_items: [
          { kind: "fault", text: "Ceilometer window dirty", told: null },
        ],
        notes: [{ heading: "weather", text: "Showers after dark" }],
        previous_id: "avh_1",
        shift_code: "E",
      })
    )
  );
});

it("keeps what was typed when the API refuses it", async () => {
  mocks.handovers.mockResolvedValue(pageOf([]));
  mocks.write.mockResolvedValue({ error: "This shift already has a handover" });
  await open();
  const note = screen.getByLabelText<HTMLTextAreaElement>(WEATHER);
  fireEvent.change(note, { target: { value: "Showers" } });
  fireEvent.click(screen.getByRole("button", { name: SIGN }));
  expect(
    await screen.findByText("This shift already has a handover")
  ).toBeTruthy();
  expect(note.value).toBe("Showers");
});

it("keeps what was typed when the connection drops", async () => {
  mocks.handovers.mockResolvedValue(pageOf([]));
  mocks.write.mockRejectedValue(new Error("offline"));
  await open();
  const note = screen.getByLabelText<HTMLTextAreaElement>(WEATHER);
  fireEvent.change(note, { target: { value: "Showers" } });
  fireEvent.click(screen.getByRole("button", { name: SIGN }));
  expect(await screen.findByText(DROPPED)).toBeTruthy();
  expect(note.value).toBe("Showers");
});

it("keeps the shift and the text when the page would offer another shift", async () => {
  mocks.handovers.mockResolvedValue(pageOf([]));
  const page = () => Page({ searchParams: Promise.resolve({}) });
  const { rerender } = render(await page());
  expect(screen.getByRole("heading", { name: HAND_OVER_MORNING })).toBeTruthy();
  // Nothing typed: it follows the page.
  vi.setSystemTime(new Date("2026-12-24T23:30:00Z"));
  rerender(await page());
  expect(screen.getByRole("heading", { name: HAND_OVER })).toBeTruthy();

  fireEvent.change(screen.getByLabelText(WEATHER), {
    target: { value: "Showers" },
  });
  vi.setSystemTime(new Date("2026-12-25T07:30:00Z"));
  rerender(await page());
  expect(screen.getByRole("heading", { name: HAND_OVER })).toBeTruthy();
  expect(screen.getByLabelText<HTMLTextAreaElement>(WEATHER).value).toBe(
    "Showers"
  );
  // Also when the page has no shift to offer any more.
  mocks.catalogue.mockResolvedValue({ data: [], ok: true });
  rerender(await page());
  fireEvent.click(screen.getByRole("button", { name: SIGN }));
  mocks.refill.mockResolvedValue({ lines: [] });
  await screen.findByText(NOT_READ);
  fireEvent.click(await screen.findByRole("button", { name: SIGN }));
  await screen.findByText(OLD_LINES);
  fireEvent.click(await screen.findByRole("button", { name: SIGN }));
  await waitFor(() =>
    expect(mocks.write).toHaveBeenCalledWith(
      ANN,
      expect.objectContaining({ shift_code: "E" })
    )
  );
  // Saved: it follows the page again.
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: SIGN })).toBeNull()
  );
});

it("keeps the typed handover when the record cannot be read again", async () => {
  const page = () => Page({ searchParams: Promise.resolve({}) });
  const { rerender } = render(await page());
  fireEvent.change(screen.getByLabelText(WEATHER), {
    target: { value: "Showers" },
  });
  mocks.handovers.mockResolvedValue({ message: "No answer.", ok: false });
  rerender(await page());
  expect(screen.getByText("No answer.")).toBeTruthy();
  expect(screen.getByLabelText<HTMLTextAreaElement>(WEATHER).value).toBe(
    "Showers"
  );
  mocks.handovers.mockResolvedValue(pageOf([NEWEST]));
  rerender(await page());
  expect(screen.getByLabelText<HTMLTextAreaElement>(WEATHER).value).toBe(
    "Showers"
  );
});

it("asks before a remark is lost, and is empty again once it is signed", async () => {
  await open();
  const asks = () =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const remark = screen.getByLabelText<HTMLTextAreaElement>(REMARK);
  fireEvent.change(remark, { target: { value: "Agreed" } });
  expect(asks()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: ACCEPT }));
  await waitFor(() => expect(remark.value).toBe(""));
  // The hook drops its listener in an effect, which can run after the text.
  await waitFor(() => expect(asks()).toBe(false));
});

it("tells a reader without the shift role that they cannot sign", async () => {
  await open();
  expect(screen.queryByText(NO_ROLE)).toBeNull();
  cleanup();
  mocks.handovers.mockResolvedValue({
    data: { ...pageOf([NEWEST]).data, can_accept: false, can_write: false },
    ok: true,
  });
  await open();
  expect(screen.getByText(NO_ROLE)).toBeTruthy();
  expect(screen.queryByRole("button", { name: ACCEPT })).toBeNull();
  expect(screen.queryByLabelText(WEATHER)).toBeNull();
});

it("says that the filled-in lines were not compared again", async () => {
  await open();
  expect(screen.queryByText(NOT_COMPARED)).toBeNull();
  cleanup();
  mocks.handovers.mockResolvedValue(
    pageOf([
      {
        ...NEWEST,
        lines: [
          {
            as_of: null,
            heading: "weather",
            source: "Latest METAR",
            text: "No METAR found",
          },
        ],
      },
    ])
  );
  await open();
  expect(screen.getByText(NOT_COMPARED)).toBeTruthy();
});

it("leaves every way off the page to the browser once something is typed", async () => {
  const opened = vi.fn((event: { preventDefault: () => void }) =>
    event.preventDefault()
  );
  // As a link of the menu: it changes the page itself, without a page load.
  render(
    <a href="/hr" onClick={opened}>
      Menu link
    </a>
  );
  await open();
  const link = screen.getByText("Menu link");
  const duties = screen.getByRole("link", { name: "What each shift owes" });
  // Not a link of Next, which would take the click and never let the browser ask.
  expect(fireEvent.click(duties)).toBe(true);
  expect(fireEvent.click(link)).toBe(false);
  expect(opened).toHaveBeenCalledTimes(1);
  const asks = () =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(asks()).toBe(false);

  fireEvent.change(screen.getByLabelText(WEATHER), {
    target: { value: "Showers" },
  });
  expect(fireEvent.click(link)).toBe(true);
  expect(opened).toHaveBeenCalledTimes(1);
  expect(asks()).toBe(true);
  // In another tab nothing is lost.
  fireEvent.click(link, { ctrlKey: true });
  expect(opened).toHaveBeenCalledTimes(2);
});

it("holds the back button once something is typed, and says so", async () => {
  const navigation = new EventTarget();
  vi.stubGlobal("navigation", navigation);
  const said = vi.spyOn(toast, "warning");
  const goesBack = (sameDocument = true) =>
    navigation.dispatchEvent(
      Object.assign(new Event("navigate", { cancelable: true }), {
        destination: { sameDocument },
        navigationType: "traverse",
      })
    );
  await open();
  expect(goesBack()).toBe(true);

  fireEvent.change(screen.getByLabelText(WEATHER), {
    target: { value: "Showers" },
  });
  expect(goesBack()).toBe(false);
  expect(said).toHaveBeenCalledTimes(1);
  // The second press leaves; much later it is a first one again.
  expect(goesBack()).toBe(true);
  vi.setSystemTime(Date.now() + 60_000);
  // The browser itself asks before another page load.
  expect(goesBack(false)).toBe(true);
  expect(said).toHaveBeenCalledTimes(1);
  expect(goesBack()).toBe(false);
  expect(said).toHaveBeenCalledTimes(2);
  vi.unstubAllGlobals();
});

const OTHER = "Somebody else is signed in.";
const BEN = { email: "ben@example.com", name: "Ben Example" };

it("fills in old lines again before anybody signs them", async () => {
  mocks.handovers.mockResolvedValue(pageOf([]));
  const fresh = { heading: "warnings", source: "Public warnings", text: "New" };
  mocks.refill
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ error: OTHER, signedIn: BEN })
    .mockResolvedValue({ lines: [fresh] });
  await open();
  const note = screen.getByLabelText<HTMLTextAreaElement>(WEATHER);
  fireEvent.change(note, { target: { value: "Showers" } });
  vi.setSystemTime(new Date("2026-12-24T19:45:00Z"));
  // While it signs, the button has another name.
  const sign = async () =>
    fireEvent.click(await screen.findByRole("button", { name: SIGN }));
  await sign();
  expect(await screen.findByText(NOT_READ)).toBeTruthy();
  await sign();
  expect(await screen.findByText(OTHER)).toBeTruthy();
  expect(screen.queryByText("New")).toBeNull();
  await sign();
  expect(await screen.findByText(OLD_LINES)).toBeTruthy();
  expect(screen.getByText("New")).toBeTruthy();
  expect(note.value).toBe("Showers");
  expect(mocks.write).not.toHaveBeenCalled();
  await sign();
  await waitFor(() =>
    expect(mocks.write).toHaveBeenCalledWith(
      ANN,
      expect.objectContaining({ lines: [fresh] })
    )
  );
});

it("offers no handover while the roster has no shift hours, only a correction", async () => {
  mocks.catalogue.mockResolvedValue({ data: [], ok: true });
  await open();
  expect(screen.getByText(NO_HOURS)).toBeTruthy();
  expect(screen.queryByRole("button", { name: SIGN })).toBeNull();
  expect(screen.getByRole("button", { name: ACCEPT })).toBeTruthy();
  cleanup();
  mocks.handovers.mockResolvedValue(
    pageOf([{ ...NEWEST, created_by_me: true }])
  );
  await open({ correct: "1" });
  expect(screen.getByRole("button", { name: SIGN })).toBeTruthy();
  expect(screen.queryByText(NO_HOURS)).toBeNull();
});

it("hands over another shift when the writer chooses it", async () => {
  mocks.handovers.mockResolvedValue(pageOf([]));
  await open({ shift: "2026-12-24T09:45:00.000Z" });
  expect(screen.getByRole("heading", { name: HAND_OVER_MORNING })).toBeTruthy();
  expect(screen.getByRole("link", { name: EVENING_LINK })).toBeTruthy();
});

it("lets an earlier handover still be taken over", async () => {
  mocks.handovers.mockResolvedValue(
    pageOf([
      { ...NEWEST, created_by_me: true, id: "avh_2" },
      { ...NEWEST, period_from: "2026-12-24T02:30:00Z" },
    ])
  );
  await open();
  fireEvent.click(screen.getByRole("button", { hidden: true, name: ACCEPT }));
  await waitFor(() =>
    expect(mocks.accept).toHaveBeenCalledWith(ANN, "avh_1", "", 0)
  );
});

it("starts a correction from what was signed, then leaves it", async () => {
  mocks.handovers.mockResolvedValue(
    pageOf([{ ...NEWEST, created_by_me: true, items: [] }])
  );
  await open({ correct: "1" });
  expect(screen.getByLabelText<HTMLTextAreaElement>(WEATHER).value).toBe(
    "Haze from the east"
  );
  fireEvent.click(screen.getByRole("button", { name: SIGN }));
  await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/handover"));
  expect(mocks.write).toHaveBeenCalledWith(
    ANN,
    expect.objectContaining({ correction: true, shift_code: "M" })
  );
});

it("only shows it to a reader, and says when it cannot be read", async () => {
  mocks.handovers.mockResolvedValue(pageOf([NEWEST], false));
  await open();
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();
  mocks.handovers.mockResolvedValue({
    message: "Your account cannot read the shift handovers.",
    ok: false,
  });
  await open();
  expect(
    screen.getByText("Your account cannot read the shift handovers.")
  ).toBeTruthy();
});

it("lets only an administrator remove a person, and shows who did", async () => {
  await open();
  expect(screen.queryByLabelText("Words to remove")).toBeNull();
  cleanup();

  const removals = [
    {
      places: 2,
      reason: "requested" as const,
      removed_at: "2026-12-24T19:00:00Z",
      removed_by_name: "Example Admin",
    },
  ];
  mocks.remove.mockResolvedValue({
    elsewhere: [{ id: "avh_9", page: 3, title: "Night shift, 1 Dec 22:15" }],
  });
  mocks.handovers.mockResolvedValue(
    pageOf([{ ...NEWEST, removals }], false, true)
  );
  await open();
  expect(screen.getByText(REMOVED_BY)).toBeTruthy();
  const words = screen.getByLabelText<HTMLInputElement>("Words to remove");
  fireEvent.change(words, { target: { value: "Jo Example" } });
  fireEvent.change(screen.getByLabelText("Why"), {
    target: { value: "mistake" },
  });
  fireEvent.click(screen.getByLabelText(CANNOT_UNDO));
  fireEvent.click(screen.getByText("Remove these words"));
  await waitFor(() =>
    expect(mocks.remove).toHaveBeenCalledWith(
      ANN,
      "avh_1",
      "Jo Example",
      "mistake"
    )
  );
  const other = await screen.findByRole("link", { name: ANOTHER });
  expect(other.getAttribute("href")).toBe("/handover?page=3&open=avh_9#avh_9");
  expect(words.value).toBe("");
});

it("sends with a correction which removals its texts already had", async () => {
  const removals = [
    {
      places: 1,
      reason: "requested" as const,
      removed_at: "2026-12-24T19:00:00Z",
      removed_by_name: null,
    },
  ];
  mocks.handovers.mockResolvedValue(
    pageOf([{ ...NEWEST, created_by_me: true, items: [], removals }])
  );
  await open({ correct: "1" });
  fireEvent.click(screen.getByRole("button", { name: SIGN }));
  await waitFor(() =>
    expect(mocks.write).toHaveBeenCalledWith(
      ANN,
      expect.objectContaining({ previous_removals: 1 })
    )
  );
});

it("asks a signer to correct removed words only where a correction is offered", async () => {
  const signed = {
    ...NEWEST,
    created_by_me: true,
    removals: [
      {
        places: 1,
        reason: "requested" as const,
        removed_at: "2026-12-24T19:00:00Z",
        removed_by_name: null,
      },
    ],
  };
  mocks.handovers.mockResolvedValue(pageOf([signed]));
  await open();
  expect(screen.getByText(MAY_CORRECT)).toBeTruthy();
  cleanup();

  mocks.handovers.mockResolvedValue(
    pageOf([{ ...NEWEST, id: "avh_2" }, signed])
  );
  await open();
  expect(screen.getByText(TELL_THE_SHIFT)).toBeTruthy();
});

it("shows older pages without a form, for a removal long afterwards", async () => {
  const found = pageOf([NEWEST], true, true);
  mocks.handovers.mockResolvedValue({
    ...found,
    data: { ...found.data, page: 2, total_pages: 3 },
  });
  await open({ page: "2" });
  expect(mocks.handovers).toHaveBeenCalledWith(2);
  expect(screen.queryByText(SIGN)).toBeNull();
  expect(screen.getByText("Remove these words")).toBeTruthy();
  expect(screen.getByText("Older").closest("a")?.getAttribute("href")).toBe(
    "/handover?page=3"
  );
  const folded = () =>
    document.getElementById("avh_1")?.hasAttribute("open") === false;
  expect(folded()).toBe(true);
  cleanup();
  // A link to one handover shows it unfolded.
  await open({ open: "avh_1", page: "2" });
  expect(folded()).toBe(false);
  cleanup();
  await open({ page: "none" });
  expect(mocks.handovers).toHaveBeenLastCalledWith(1);
});

it("does not ask again about a fault when the writer corrects", async () => {
  mocks.handovers.mockResolvedValue(
    pageOf([{ ...NEWEST, created_by_me: true }])
  );
  await open({ correct: "1" });
  expect(screen.getByLabelText<HTMLSelectElement>(STILL_OPEN).value).toBe(
    "open"
  );
  fireEvent.click(screen.getByRole("button", { name: SIGN }));
  await waitFor(() =>
    expect(mocks.write).toHaveBeenCalledWith(
      ANN,
      expect.objectContaining({
        carried: [{ key: "avi_1", state: "open", update: null }],
      })
    )
  );
});

it("does not exist while its switch is off", async () => {
  // Also for a person whom the API would refuse.
  mocks.on = new Set();
  mocks.handovers.mockClear();
  await expect(open({})).rejects.toThrow("not found");
  expect(mocks.handovers).not.toHaveBeenCalled();
});

const SIGNED = {
  ...NEWEST,
  created_by_me: true,
  accepted_at: "2026-12-24T18:00:00Z",
  accepted_by_name: "Ben",
};
const LATER = {
  created_at: "2026-12-25T02:10:00Z",
  created_by_name: "Ann",
  text: "Mast checked",
};
const ADD = "Add a correction";

it("offers additions after both signatures even on the old correction link", async () => {
  mocks.handovers.mockResolvedValue(
    pageOf([
      {
        ...SIGNED,
        corrections: [
          LATER,
          {
            ...LATER,
            created_at: "2026-12-25T02:20:00Z",
            text: "Cable replaced",
          },
        ],
      },
    ])
  );
  await open({ correct: "1" });
  expect(screen.queryByText("Correct this handover")).toBeNull();
  const content = document.body.textContent ?? "";
  expect(content.indexOf("Taken over by")).toBeLessThan(
    content.indexOf("Mast checked")
  );
  expect(content.indexOf("Mast checked")).toBeLessThan(
    content.indexOf("Cable replaced")
  );
  expect(content).toContain("Ann, 24 Dec 2026 22:10");
  expect(screen.getByLabelText(ADD)).toBeTruthy();
});

it("shows earlier additions and requires the write key", async () => {
  for (const write of [true, false]) {
    const found = pageOf(
      [NEWEST, { ...SIGNED, id: "avh_2", corrections: [LATER] }],
      write
    );
    found.data.can_accept = !write;
    mocks.handovers.mockResolvedValue(found);
    await open({ open: "avh_2" });
    expect(document.querySelector("summary")?.textContent).toContain(
      "correction added"
    );
    expect(screen.getByText("Mast checked")).toBeTruthy();
    if (write) {
      expect(screen.getByLabelText(ADD).closest("details")?.id).toBe("avh_2");
    } else {
      expect(screen.queryByLabelText(ADD)).toBeNull();
    }
    cleanup();
  }
});

it("hides additions while waiting, after replacement, at capacity and for readers", async () => {
  for (const found of [
    pageOf([NEWEST]),
    pageOf([{ ...SIGNED, corrected_by_id: "avh_3" }]),
    pageOf([
      {
        ...SIGNED,
        corrections: Array.from({ length: 50 }, (_, i) => ({
          ...LATER,
          created_at: new Date(i).toISOString(),
        })),
      },
    ]),
    pageOf([SIGNED], false, true),
  ]) {
    mocks.handovers.mockResolvedValue(found);
    await open();
    expect(screen.queryByLabelText(ADD)).toBeNull();
    cleanup();
  }
});

it("keeps a correction after a refusal and a lost answer", async () => {
  mocks.handovers.mockResolvedValue(
    pageOf([{ ...SIGNED, corrections: [LATER] }])
  );
  mocks.add
    .mockResolvedValueOnce({ error: "Read it again." })
    .mockRejectedValueOnce(new Error("lost"));
  await open();
  const field = screen.getByLabelText<HTMLTextAreaElement>(ADD);
  fireEvent.change(field, { target: { value: "New detail" } });
  for (const message of ["Read it again.", DROPPED]) {
    fireEvent.click(
      await screen.findByRole("button", { name: "Save correction" })
    );
    expect(await screen.findByText(message)).toBeTruthy();
    expect(field.value).toBe("New detail");
    expect(mocks.add).toHaveBeenCalledWith(ANN, "avh_1", {
      text: "New detail",
      seen_corrections: 1,
      seen_removals: 0,
    });
  }
});

it("shows an older API response without a corrections list", async () => {
  const { corrections: _missing, ...legacy } = SIGNED;
  mocks.handovers.mockResolvedValue(pageOf([legacy as HandoverPublic]));
  await open();
  expect(screen.queryByText("Corrections added after signing")).toBeNull();
  expect(screen.getByLabelText(ADD)).toBeTruthy();
});

it("keeps the draft and uses refreshed counts after a correction conflict", async () => {
  mocks.handovers.mockResolvedValue(pageOf([SIGNED]));
  mocks.add
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce({
      error: "Read the new correction.",
      conflict: true,
    })
    .mockResolvedValueOnce({ ok: true });
  const { rerender } = await open();
  const field = screen.getByLabelText<HTMLTextAreaElement>(ADD);
  fireEvent.change(field, { target: { value: "New detail" } });
  for (const message of [DROPPED, "Read the new correction."]) {
    fireEvent.click(
      await screen.findByRole("button", { name: "Save correction" })
    );
    expect(await screen.findByText(message)).toBeTruthy();
    expect(field.value).toBe("New detail");
  }

  mocks.handovers.mockResolvedValue(
    pageOf([{ ...SIGNED, corrections: [LATER] }])
  );
  rerender(await Page({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText("Mast checked")).toBeTruthy();
  expect(field.value).toBe("New detail");
  expect(mocks.add.mock.calls.map((call) => call[2].seen_corrections)).toEqual([
    0, 0,
  ]);
  fireEvent.click(
    await screen.findByRole("button", { name: "Save correction" })
  );
  await waitFor(() => expect(field.value).toBe(""));
  expect(mocks.add).toHaveBeenLastCalledWith(ANN, "avh_1", {
    text: "New detail",
    seen_corrections: 1,
    seen_removals: 0,
  });
});

const SAVED = "This correction is already saved.";
const SAVE = "Save correction";
const UNREAD = "We could not read the shift handovers.";
const LAST_READ = /last read/iu;
const CONFLICT = "Read the new correction.";

it.each([
  ["the newest correction", [LATER], LATER.text],
  [
    "text with surrounding spaces",
    [{ ...LATER, text: " Mast checked " }],
    "  Mast checked  ",
  ],
  [
    "a correction before a colleague's",
    [
      LATER,
      { ...LATER, created_at: "2026-12-25T02:20:00Z", text: "Cable replaced" },
    ],
    LATER.text,
  ],
] as const)(
  "does not resend %s after a lost answer and a conflict",
  async (_label, corrections, text) => {
    mocks.handovers.mockResolvedValue(pageOf([SIGNED]));
    mocks.add
      .mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce({ error: CONFLICT, conflict: true })
      .mockResolvedValue({ ok: true });
    const { rerender } = await open();
    const field = screen.getByLabelText<HTMLTextAreaElement>(ADD);
    fireEvent.change(field, { target: { value: text } });
    for (const message of [DROPPED, CONFLICT]) {
      fireEvent.click(await screen.findByRole("button", { name: SAVE }));
      expect(await screen.findByText(message)).toBeTruthy();
    }
    mocks.handovers.mockResolvedValue(
      pageOf([{ ...SIGNED, corrections: [...corrections] }])
    );
    rerender(await Page({ searchParams: Promise.resolve({}) }));
    fireEvent.click(await screen.findByRole("button", { name: SAVE }));
    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(field.value).toBe("");
    expect(screen.getByRole("status").textContent).toBe(SAVED);
    expect(screen.queryByText(CONFLICT)).toBeNull();
    fireEvent.change(field, { target: { value: "Another detail" } });
    expect(screen.queryByText(SAVED)).toBeNull();
  }
);

it.each([
  ["newest", {}, [SIGNED], false],
  ["newest after an organisation read failure", {}, [SIGNED], true],
  ["earlier", { open: "avh_1" }, [{ ...NEWEST, id: "avh_new" }, SIGNED], false],
  ["page 2", { open: "avh_1", page: "2" }, [SIGNED], false],
] as const)(
  "keeps the %s correction through a failed reread and recovery",
  async (_label, search, rows, organisationReadFailed) => {
    const found = { ...pageOf([...rows]), organisationId: "org" };
    found.data.page = "page" in search ? 2 : 1;
    mocks.handovers.mockResolvedValue(found);
    mocks.add
      .mockResolvedValueOnce({ error: CONFLICT, conflict: true })
      .mockResolvedValue({ ok: true });
    const { rerender } = await open(search);
    const field = screen.getByLabelText<HTMLTextAreaElement>(ADD);
    fireEvent.change(field, { target: { value: "New detail" } });
    fireEvent.click(screen.getByRole("button", { name: SAVE }));
    expect(await screen.findByText(CONFLICT)).toBeTruthy();
    mocks.handovers.mockResolvedValue({
      message: UNREAD,
      ok: false,
      organisationId: organisationReadFailed ? undefined : "org",
      retryable: true,
    });
    rerender(await Page({ searchParams: Promise.resolve(search) }));
    expect(screen.getByText(UNREAD)).toBeTruthy();
    expect(
      within(field.closest("fieldset") as HTMLElement).getByText(LAST_READ)
    ).toBeTruthy();
    expect(screen.getByLabelText(ADD)).toBe(field);
    expect(field.value).toBe("New detail");
    expect(screen.getByText(CONFLICT)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: SAVE }));
    expect(mocks.add).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Read handovers again" })
    );
    expect(mocks.refresh).toHaveBeenCalledTimes(1);

    mocks.handovers.mockResolvedValue({
      ...found,
      data: {
        ...found.data,
        data: rows.map((row) =>
          row.id === SIGNED.id ? { ...row, corrections: [LATER] } : row
        ),
      },
    });
    rerender(await Page({ searchParams: Promise.resolve(search) }));
    expect(screen.queryByText(UNREAD)).toBeNull();
    expect(screen.queryByText(LAST_READ)).toBeNull();
    expect(screen.getByLabelText(ADD)).toBe(field);
    expect(field.value).toBe("New detail");
    fireEvent.click(screen.getByRole("button", { name: SAVE }));
    await waitFor(() => expect(field.value).toBe(""));
    expect(mocks.add).toHaveBeenLastCalledWith(ANN, SIGNED.id, {
      seen_corrections: 1,
      seen_removals: 0,
      text: "New detail",
    });
  }
);

it("drops the last record and forms on a refused organisation read", async () => {
  mocks.handovers.mockResolvedValue({
    ...pageOf([{ ...SIGNED, corrections: [LATER] }]),
    organisationId: "org",
  });
  const { rerender } = await open();
  expect(screen.getByText(LATER.text)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(WEATHER), {
    target: { value: "Handover draft" },
  });
  mocks.handovers.mockResolvedValue({
    message: "Your account cannot read your organisations.",
    ok: false,
    organisationId: null,
    retryable: false,
  });
  rerender(await Page({ searchParams: Promise.resolve({}) }));
  expect(screen.queryByText(LATER.text)).toBeNull();
  expect(screen.queryByLabelText(ADD)).toBeNull();
  expect(screen.queryByLabelText(WEATHER)).toBeNull();
});

it("drops the last record on a refused read", async () => {
  mocks.handovers.mockResolvedValue(
    pageOf([{ ...SIGNED, corrections: [LATER] }])
  );
  const { rerender } = await open();
  expect(screen.getByText(LATER.text)).toBeTruthy();
  mocks.handovers.mockResolvedValue({
    message: "Your account cannot read the shift handovers.",
    ok: false,
    retryable: false,
  });
  rerender(await Page({ searchParams: Promise.resolve({}) }));
  expect(screen.queryByText(LATER.text)).toBeNull();
  expect(screen.queryByLabelText(ADD)).toBeNull();
});

it("does not carry a failed read's records to another page", async () => {
  mocks.handovers.mockResolvedValue(
    pageOf([{ ...SIGNED, corrections: [LATER] }])
  );
  const { rerender } = await open();
  mocks.handovers.mockResolvedValue({
    message: UNREAD,
    ok: false,
    retryable: true,
  });
  rerender(await Page({ searchParams: Promise.resolve({ page: "2" }) }));
  expect(screen.queryByText(LATER.text)).toBeNull();
  expect(screen.queryByLabelText(ADD)).toBeNull();
});

it("opens fresh forms for another organisation after recovery", async () => {
  const page = () => Page({ searchParams: Promise.resolve({}) });
  const found = { ...pageOf([SIGNED]), organisationId: "org" };
  mocks.handovers.mockResolvedValue(found);
  const { rerender } = render(await page());
  const correction = screen.getByLabelText<HTMLTextAreaElement>(ADD);
  const weather = screen.getByLabelText<HTMLTextAreaElement>(WEATHER);
  fireEvent.change(correction, { target: { value: "Correction draft" } });
  fireEvent.change(weather, { target: { value: "Handover draft" } });

  mocks.handovers.mockResolvedValue({
    message: UNREAD,
    ok: false,
    retryable: true,
  });
  rerender(await page());
  mocks.handovers.mockResolvedValue(found);
  rerender(await page());
  expect(screen.getByLabelText(WEATHER)).toBe(weather);

  mocks.handovers.mockResolvedValue({ ...found, organisationId: "other" });
  rerender(await page());
  expect(screen.getByLabelText<HTMLTextAreaElement>(ADD).value).toBe("");
  expect(screen.getByLabelText<HTMLTextAreaElement>(WEATHER).value).toBe("");
});

it("drops the old forms when a failed read names another organisation", async () => {
  mocks.handovers.mockResolvedValue({
    ...pageOf([SIGNED]),
    organisationId: "org",
  });
  const { rerender } = await open();
  fireEvent.change(screen.getByLabelText(WEATHER), {
    target: { value: "Handover draft" },
  });
  mocks.handovers.mockResolvedValue({
    message: UNREAD,
    ok: false,
    organisationId: "other",
    retryable: true,
  });
  rerender(await Page({ searchParams: Promise.resolve({}) }));
  expect(screen.queryByLabelText(ADD)).toBeNull();
  expect(screen.queryByLabelText(WEATHER)).toBeNull();
});
