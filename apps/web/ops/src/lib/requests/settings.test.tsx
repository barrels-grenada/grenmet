import type { RequestSettingsPublic } from "@barrelsgd/api-client";
import { createFetch } from "@barrelsgd/api-client";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const orgRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  orgRequest,
}));
vi.mock("@/lib/actions", async () => ({
  ...(await vi.importActual<typeof import("@/lib/actions")>("@/lib/actions")),
  membershipFor: () =>
    Promise.resolve({ organisation: { id: "org_1", name: "Example" } }),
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
      userId: OFFICER,
    }),
}));

import SettingsPage from "@/app/[org]/requests/settings/page";
import { ReportFrame } from "@/components/report-frame";
import { OpsApiError } from "@/lib/api";
import { OFFICER } from "@/test/request-fixtures";
import { SETTINGS_CONFLICT, saveSettings } from "./settings";
import { saveSettingsSchema } from "./settings-inputs";

const BOTH_KEYS = /both the requests inbox and camera footage requests/u;
const NOW: RequestSettingsPublic = {
  open_kinds: ["feedback"],
  airports: ["North"],
  teams: ["Terminal desk", "Ramp"],
  retention_days: 180,
  can_change: true,
};

async function show(settings: RequestSettingsPublic) {
  orgRequest.mockResolvedValue(settings);
  const page = await SettingsPage({ params: Promise.resolve({ org: "gaa" }) });
  render(await ReportFrame(page.props as Parameters<typeof ReportFrame>[0]));
}

/** What the browser sends for the form as it is on the screen. */
function posted(): Record<string, unknown> {
  const form = screen.getByRole("button").closest("form");
  if (!form) throw new Error("no form");
  return Object.fromEntries(new FormData(form));
}
const save = (fields: Record<string, unknown>) =>
  saveSettings("tok", "gaa", saveSettingsSchema.parse(fields));

beforeEach(() => orgRequest.mockReset());
afterEach(cleanup);

describe("the settings of the requests", () => {
  it("leaves both new forms closed until selected", async () => {
    await show(NOW);
    for (const name of ["Noise complaint", "Camera footage request"]) {
      expect(screen.getByRole("checkbox", { name })).not.toBeChecked();
    }
    expect(
      saveSettingsSchema.parse({
        ...posted(),
        open_noise: "1",
        open_footage: "1",
        staffed: "1",
      }).body.open_kinds
    ).toEqual(["feedback", "noise", "footage"]);
  });

  it("explains the two permissions at the footage switch and keeps the API refusal", async () => {
    await show(NOW);
    expect(
      screen.getByRole("checkbox", { name: "Camera footage request" })
    ).toHaveAccessibleDescription(BOTH_KEYS);
    const message =
      "To open Camera footage, give an active staff member access to both the requests inbox and camera footage requests.";
    orgRequest.mockResolvedValueOnce(NOW);
    orgRequest.mockRejectedValueOnce(new OpsApiError(409, message));
    expect(
      await save({ ...posted(), open_footage: "1", staffed: "1" })
    ).toEqual({
      kind: "conflict",
      message,
    });
  });

  it("goes back unchanged when nothing was touched", async () => {
    await show(NOW);
    const { can_change: _can, ...rest } = NOW;
    expect(saveSettingsSchema.parse(posted()).body).toEqual(rest);
  });

  it("opens a form only when somebody reads its requests", async () => {
    await show(NOW);
    const form = { ...posted(), open_filming: "1" };
    orgRequest.mockClear();
    expect(await save(form)).toMatchObject({
      kind: "failed",
      refused: true,
    });
    expect(orgRequest).toHaveBeenCalledTimes(1);
    orgRequest.mockClear();
    expect(await save({ ...form, staffed: "1" })).toMatchObject({ kind: "ok" });
    expect(orgRequest).toHaveBeenCalledTimes(2);
  });

  it("closes a form without that tick", async () => {
    await show(NOW);
    const { open_feedback: _open, ...form } = posted();
    expect(saveSettingsSchema.parse(form).body.open_kinds).toEqual([]);
    expect(await save(form)).toMatchObject({ kind: "ok" });
  });

  it("saves nothing over a colleague's change", async () => {
    await show(NOW);
    const form = posted();
    orgRequest.mockClear();
    orgRequest.mockResolvedValue({ ...NOW, open_kinds: [] });
    expect(await save(form)).toMatchObject({ kind: "conflict" });
    expect(orgRequest).toHaveBeenCalledTimes(1);
  });

  it("takes the same save again when its first answer was lost", async () => {
    await show(NOW);
    const form = { ...posted(), teams: "Ramp" };
    orgRequest.mockResolvedValue({ ...NOW, teams: ["Ramp"] });
    expect(await save(form)).toMatchObject({ kind: "ok" });
    expect(await save({ ...form, teams: "Gate" })).toMatchObject({
      kind: "conflict",
    });
  });

  it("says so when a colleague saved in the same second", async () => {
    await show(NOW);
    const form = posted();
    orgRequest.mockResolvedValueOnce(NOW);
    orgRequest.mockRejectedValueOnce(
      new OpsApiError(409, "The settings changed after they were read")
    );
    expect(await save(form)).toEqual({
      kind: "conflict",
      message: SETTINGS_CONFLICT,
    });
  });

  it("sends FastAPI what was shown, and not without who opened the page", async () => {
    await show(NOW);
    const form = posted();
    const { can_change: _can, ...shown } = NOW;
    const sent = vi.fn(() => Promise.resolve(Response.json(NOW)));
    orgRequest.mockResolvedValueOnce(NOW);
    orgRequest.mockImplementationOnce((_t, _o, _s, run) =>
      run(
        createFetch({
          baseURL: "https://api.test",
          transport: sent as never,
        })
      )
    );
    await save({ ...form, teams: "Ramp" });
    const [[{ body }]] = sent.mock.calls as unknown as [[{ body: string }]];
    expect(JSON.parse(body)).toEqual({
      ...shown,
      teams: ["Ramp"],
      seen: shown,
    });
    const { writer: _writer, ...nameless } = form;
    expect(saveSettingsSchema.safeParse(nameless).success).toBe(false);
  });

  it("reads one name on each line and says what is wrong", () => {
    const form = {
      airports: "",
      retention_days: "180",
      seen: "x",
      writer: OFFICER,
    };
    const parse = (teams: string, days = "180") =>
      saveSettingsSchema.safeParse({ ...form, retention_days: days, teams });
    expect(parse(" Ramp \r\n\r\nGate").data?.body.teams).toEqual([
      "Ramp",
      "Gate",
    ]);
    expect(parse("Ramp\nRamp").error?.issues[0]?.message).toBe(
      "Two of the teams are the same"
    );
    expect(parse("", "30").error?.issues[0]?.message).toBe(
      "Give a number of days from 90 to 730"
    );
  });

  it("shows a person who may only read them no form", async () => {
    await show({ ...NOW, can_change: false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByText("Open on the website: Feedback or compliment.")
    ).toBeVisible();
  });

  it("wraps a long team name in the read-only settings", async () => {
    const team = "A".repeat(80);
    await show({ ...NOW, can_change: false, teams: [team] });
    expect(screen.getByText(`Teams: ${team}.`)).toHaveClass("wrap-anywhere");
  });
});
