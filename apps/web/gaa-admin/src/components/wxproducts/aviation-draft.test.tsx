import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AviationDraft } from "./aviation-draft";

vi.mock("./eregister-access", () => ({
  useEregisterCan: () => () => true,
}));

const CONFLICT = /Reload it before saving/u;
const SAVED = /Revision 1 saved to FastAPI/u;
const NORTH = /North is 360, not 000/u;
const RULE_LINE = /wind_north · WMO-No. 306 FM 15/u;
const IMPORTED = /Browser draft loaded as a new unsaved draft/u;
const ID = "11111111-1111-4111-8111-111111111111";
const saved = {
  id: ID,
  revision: 1,
  kind: "METAR",
  station: "TGPY",
  message: "METAR TGPY old=",
  observed_at: "2026-09-17T12:00:45Z",
  issued_at: null,
  valid_from: null,
  valid_to: null,
  actor_id: ID,
  actor_name: "Forecaster",
  updated_at: "2026-09-17T13:00:00Z",
  state: "draft",
  time_basis: "staff_supplied",
};
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});
function typeMessage(message: string) {
  fireEvent.change(screen.getByLabelText("Coded message (UTC time groups)"), {
    target: { value: message },
  });
}

it("saves a draft with a fresh CSRF token, explicit UTC time, and unknown times left null", async () => {
  let posted: Record<string, unknown> = {};
  const fetcher = vi.fn((url: string, init?: RequestInit) => {
    if (url.includes("browser-session"))
      return Promise.resolve(json({ csrfToken: "token", userId: ID }));
    posted = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("token");
    return Promise.resolve(
      json({
        ...saved,
        id: posted.id,
        message: posted.message,
        observed_at: posted.observed_at,
      })
    );
  });
  vi.stubGlobal("fetch", fetcher);
  render(<AviationDraft />);
  typeMessage("METAR TGPY draft=");
  fireEvent.change(screen.getByLabelText("Observation time (UTC)"), {
    target: { value: "2026-09-17T12:00" },
  });
  fireEvent.click(screen.getByText("Save draft"));
  await screen.findByText(SAVED);
  expect(posted).toMatchObject({
    expected_revision: 0,
    observed_at: "2026-09-17T12:00:00.000Z",
    issued_at: null,
    valid_from: null,
    valid_to: null,
  });
});

it("preserves edited text on a stale revision conflict", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("browser-session"))
        return Promise.resolve(json({ csrfToken: "token", userId: ID }));
      if (!init?.method) return Promise.resolve(json({ drafts: [saved] }));
      return Promise.resolve(
        json({ detail: "This product changed. Reload it before saving." }, 409)
      );
    })
  );
  render(<AviationDraft />);
  fireEvent.click(screen.getByText("Load saved drafts"));
  fireEvent.click(
    await screen.findByText(`Revision 1 · ${saved.updated_at} · Forecaster`)
  );
  typeMessage("My unsaved correction");
  fireEvent.click(screen.getByText("Save draft"));
  await screen.findByText(CONFLICT);
  expect(screen.getByLabelText("Coded message (UTC time groups)")).toHaveValue(
    "My unsaved correction"
  );
});

it("imports local text without removing the original or saving automatically", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  localStorage.setItem("gms-aviation-draft:METAR:TGPY", "Old browser draft");
  render(<AviationDraft />);
  fireEvent.click(screen.getByText("Import browser draft"));
  await screen.findByText(IMPORTED);
  expect(screen.getByLabelText("Coded message (UTC time groups)")).toHaveValue(
    "Old browser draft"
  );
  expect(localStorage.getItem("gms-aviation-draft:METAR:TGPY")).toBe(
    "Old browser draft"
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps seconds when loading an existing draft and prompts before replacing edits", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => json({ drafts: [saved] }))
  );
  render(<AviationDraft />);
  fireEvent.click(screen.getByText("Load saved drafts"));
  fireEvent.click(
    await screen.findByText(`Revision 1 · ${saved.updated_at} · Forecaster`)
  );
  expect(screen.getByLabelText("Observation time (UTC)")).toHaveValue(
    "2026-09-17T12:00:45"
  );
  typeMessage("Unsaved");
  fireEvent.click(screen.getByText("TAF"));
  await screen.findByText(
    "Save your changes or discard them before switching drafts."
  );
  expect(screen.getByLabelText("Coded message (UTC time groups)")).toHaveValue(
    "Unsaved"
  );
  fireEvent.click(screen.getByText("Discard unsaved changes"));
  // Asked first: the edit stays until the discard is confirmed.
  fireEvent.click(await screen.findByText("Keep editing"));
  expect(screen.getByLabelText("Coded message (UTC time groups)")).toHaveValue(
    "Unsaved"
  );
  fireEvent.click(screen.getByText("Discard unsaved changes"));
  fireEvent.click(await screen.findByText("Discard changes"));
  expect(screen.getByLabelText("Coded message (UTC time groups)")).toHaveValue(
    saved.message
  );
});

it("reselecting the current report type starts a fresh draft", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => json({ drafts: [saved] }))
  );
  render(<AviationDraft />);
  fireEvent.click(screen.getByText("Load saved drafts"));
  fireEvent.click(
    await screen.findByText(`Revision 1 · ${saved.updated_at} · Forecaster`)
  );
  expect(screen.getByLabelText("Coded message (UTC time groups)")).toHaveValue(
    saved.message
  );
  // The saved draft is a METAR; clicking METAR again clears it for a new one.
  fireEvent.click(screen.getByText("METAR"));
  expect(screen.getByLabelText("Coded message (UTC time groups)")).toHaveValue(
    ""
  );
});

it("shows which group and rule failed, and clears findings when the text changes", async () => {
  let posted: Record<string, unknown> = {};
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("browser-session"))
        return Promise.resolve(json({ csrfToken: "token", userId: ID }));
      expect(url).toContain("/aviation/drafts/validate");
      posted = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Promise.resolve(
        json({
          valid: false,
          issues: [
            {
              severity: "error",
              code: "wind_north",
              group: "00008KT",
              message: "North is 360, not 000.",
              rule: "WMO-No. 306 FM 15; ICAO Annex 3 App. 3",
            },
            {
              severity: "warning",
              code: "no_terminator",
              group: null,
              message: "End the message with =.",
              rule: "WMO-No. 306 FM 15; ICAO Annex 3 App. 3",
            },
          ],
        })
      );
    })
  );
  render(<AviationDraft />);
  typeMessage("METAR TGPY 181200Z 00008KT");
  fireEvent.click(screen.getByText("Check coding"));
  await screen.findByText(NORTH);
  expect(screen.getByText("00008KT")).toBeTruthy();
  expect(screen.getByText(RULE_LINE)).toBeTruthy();
  expect(posted).toMatchObject({ kind: "METAR", station: "TGPY" });
  typeMessage("METAR TGPY 181200Z 36008KT");
  expect(screen.queryByText(NORTH)).toBeNull();
});

it("opens on the message type its link asks for, METAR otherwise", () => {
  const view = render(<AviationDraft initialKind="TAF" />);
  expect(screen.getByRole("tab", { name: "TAF" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  view.unmount();
  render(<AviationDraft />);
  expect(screen.getByRole("tab", { name: "METAR" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
});

const OBSERVED = "Observation time (UTC)";
const FROM_MESSAGE = /Read from the message/u;
const OTHER_TIME = /The message says/u;
const AGED = /This observation is \d+ days old/u;

it("reads the times from a new message and says so, until a person changes one", () => {
  vi.setSystemTime(new Date("2026-12-24T11:55:00Z"));
  render(<AviationDraft />);
  typeMessage("METAR TGPY 241200Z 09012KT=");
  expect(screen.getByLabelText(OBSERVED)).toHaveValue("2026-12-24T12:00");
  expect(screen.getAllByText(FROM_MESSAGE)).toHaveLength(1);
  typeMessage("METAR TGPY 241100Z 09012KT=");
  expect(screen.getByLabelText(OBSERVED)).toHaveValue("2026-12-24T11:00");
  typeMessage("METAR TGPY 24");
  expect(screen.getByLabelText(OBSERVED)).toHaveValue("");

  fireEvent.change(screen.getByLabelText(OBSERVED), {
    target: { value: "2026-12-24T10:58" },
  });
  typeMessage("METAR TGPY 241200Z=");
  expect(screen.getByLabelText(OBSERVED)).toHaveValue("2026-12-24T10:58");
  expect(screen.queryByText(FROM_MESSAGE)).toBeNull();
});

it("fills the issue time and validity of a TAF", () => {
  vi.setSystemTime(new Date("2026-12-24T15:50:00Z"));
  render(<AviationDraft initialKind="TAF" />);
  typeMessage("TAF TGPY 241600Z 2418/2518 09012KT 9999 SCT020=");
  expect(screen.getByLabelText("Intended issue time (UTC)")).toHaveValue(
    "2026-12-24T16:00"
  );
  expect(screen.getByLabelText("Validity start (UTC)")).toHaveValue(
    "2026-12-24T18:00"
  );
  expect(screen.getByLabelText("Validity end (UTC)")).toHaveValue(
    "2026-12-25T18:00"
  );
  expect(screen.getByLabelText(OBSERVED)).toHaveValue("");
});

it("says how old an old observation is", () => {
  vi.setSystemTime(new Date("2026-12-24T11:55:00Z"));
  render(<AviationDraft />);
  typeMessage("METAR TGPY 201200Z=");
  expect(screen.getByText(AGED)).toBeInTheDocument();
});

it("gives no time to an imported message, whose month nobody knows", async () => {
  localStorage.setItem("gms-aviation-draft:METAR:TGPY", "METAR TGPY 101200Z=");
  render(<AviationDraft />);
  fireEvent.click(screen.getByText("Import browser draft"));
  await screen.findByText(IMPORTED);
  typeMessage("METAR TGPY 101200Z 09012KT=");
  expect(screen.getByLabelText(OBSERVED)).toHaveValue("");
});

it("keeps the times of a saved draft when its text changes, and says when they differ", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("browser-session"))
        return Promise.resolve(json({ csrfToken: "token", userId: ID }));
      const posted = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Promise.resolve(json({ ...saved, id: posted.id }));
    })
  );
  render(<AviationDraft />);
  const day = String(new Date().getUTCDate()).padStart(2, "0");
  typeMessage(`METAR TGPY ${day}0000Z=`);
  const { value } = screen.getByLabelText<HTMLInputElement>(OBSERVED);
  expect(value).toContain("T00:00");
  fireEvent.click(screen.getByText("Save draft"));
  await screen.findByText(SAVED);
  typeMessage("METAR CC");
  expect(screen.getByLabelText(OBSERVED)).toHaveValue(value);
  typeMessage(`METAR CCA TGPY ${day}0001Z=`);
  expect(screen.getByLabelText(OBSERVED)).toHaveValue(value);
  expect(
    screen.getByText(`The message says day ${day}, 00:01 UTC.`)
  ).toBeInTheDocument();
});

it("gives a loaded draft no new time while its text is edited", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => json({ drafts: [{ ...saved, observed_at: null }] }))
  );
  render(<AviationDraft />);
  fireEvent.click(screen.getByText("Load saved drafts"));
  fireEvent.click(
    await screen.findByText(`Revision 1 · ${saved.updated_at} · Forecaster`)
  );
  typeMessage("METAR TGPY 101200Z=");
  expect(screen.getByLabelText(OBSERVED)).toHaveValue("");
});

it("leaves a time empty that a person emptied, until the draft is discarded", async () => {
  vi.setSystemTime(new Date("2026-12-24T11:55:00Z"));
  render(<AviationDraft />);
  typeMessage("METAR TGPY 241100Z=");
  fireEvent.change(screen.getByLabelText(OBSERVED), { target: { value: "" } });
  typeMessage("METAR TGPY 241200Z=");
  expect(screen.getByLabelText(OBSERVED)).toHaveValue("");
  fireEvent.click(screen.getByText("Discard unsaved changes"));
  fireEvent.click(await screen.findByText("Discard changes"));
  typeMessage("METAR TGPY 241200Z=");
  expect(screen.getByLabelText(OBSERVED)).toHaveValue("2026-12-24T12:00");
});

it("finds no difference in a saved TAF that ended with its month", async () => {
  const taf = {
    ...saved,
    issued_at: "2026-11-29T22:00:00Z",
    kind: "TAF",
    message: "TAF TGPY 292200Z 3000/3024 09012KT 9999 SCT020=",
    observed_at: null,
    valid_from: "2026-11-30T00:00:00Z",
    valid_to: "2026-12-01T00:00:00Z",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => json({ drafts: [taf] }))
  );
  render(<AviationDraft initialKind="TAF" />);
  fireEvent.click(screen.getByText("Load saved drafts"));
  fireEvent.click(
    await screen.findByText(`Revision 1 · ${taf.updated_at} · Forecaster`)
  );
  expect(screen.getByLabelText("Validity end (UTC)")).toHaveValue(
    "2026-12-01T00:00"
  );
  expect(screen.queryByText(OTHER_TIME)).toBeNull();
});
