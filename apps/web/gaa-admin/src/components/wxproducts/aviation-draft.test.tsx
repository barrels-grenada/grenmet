import { SessionUserProvider } from "@barrelsgd/auth";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { AviationDraft as Composer } from "./aviation-draft";

vi.mock("./eregister-access", () => ({
  useEregisterCan: () => () => true,
}));

const CONFLICT = /Reload it before saving/u;
const NOT_DONE = /another person is signed in now/u;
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
const signedIn = (id: string) => ({
  email: `${id}@example.com`,
  full_name: "Forecaster",
  id,
  is_active: true,
  is_superuser: false,
});
function AviationDraft({
  user = ID,
  ...props
}: ComponentProps<typeof Composer> & { user?: string }) {
  return (
    <SessionUserProvider user={signedIn(user)}>
      <Composer {...props} />
    </SessionUserProvider>
  );
}
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}
afterEach(() => {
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

it("does not save for a page of another account, and keeps the text", async () => {
  const fetcher = vi.fn(() =>
    Promise.resolve(json({ csrfToken: "token", userId: ID }))
  );
  vi.stubGlobal("fetch", fetcher);
  render(<AviationDraft user="22222222-2222-4222-8222-222222222222" />);
  typeMessage("METAR TGPY draft=");
  fireEvent.click(screen.getByText("Save draft"));
  await screen.findByText(NOT_DONE);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Coded message (UTC time groups)")).toHaveValue(
    "METAR TGPY draft="
  );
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
