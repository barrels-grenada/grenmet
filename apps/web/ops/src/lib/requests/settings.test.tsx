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
  getSession: () => Promise.resolve({ accessToken: "tok", userId: OFFICER }),
  requireSession: () =>
    Promise.resolve({
      accessToken: "tok",
      email: "a@example.com",
      userId: OFFICER,
    }),
}));

import SettingsPage from "@/app/[org]/requests/settings/page";
import { POST } from "@/app/api/org/[org]/requests/settings/route";
import { ReportFrame } from "@/components/report-frame";
import { OpsApiError } from "@/lib/api";
import { OFFICER } from "@/test/request-fixtures";
import { SETTINGS_CONFLICT, saveSettings } from "./settings";
import { saveSettingsSchema } from "./settings-inputs";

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
  it("goes back unchanged when nothing was touched", async () => {
    await show(NOW);
    const { can_change: _can, ...rest } = NOW;
    expect(saveSettingsSchema.parse(posted()).body).toEqual(rest);
  });

  it("refuses a settings post without its writer before calling the API", async () => {
    await show(NOW);
    const { writer, ...fields } = posted();
    expect(writer).toBe(OFFICER);
    orgRequest.mockClear();
    const origin = "https://ops.barrels.gd";
    const response = await POST(
      new Request(`${origin}/api/org/gaa/requests/settings`, {
        body: JSON.stringify(fields),
        headers: {
          "content-type": "application/json",
          host: "ops.barrels.gd",
          origin,
        },
        method: "POST",
      }),
      { params: Promise.resolve({ org: "gaa" }) }
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ kind: "out-of-date" });
    expect(orgRequest).not.toHaveBeenCalled();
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
});
