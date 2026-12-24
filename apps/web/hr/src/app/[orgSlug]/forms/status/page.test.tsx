import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadStatusStaffing } from "@/lib/hr-daily-status";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyShifts } from "@/lib/hr-my-shifts";
import { loadMySignature } from "@/lib/hr-my-signature";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import DailyStatusPage from "./page";

vi.mock("@/env", () => ({
  env: { GAA_ADMIN_APP_URL: "https://portal.example.test" },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/lib/hr-my-signature", () => ({ loadMySignature: vi.fn() }));
vi.mock("@/lib/hr-my-shifts", () => ({ loadMyShifts: vi.fn() }));
vi.mock("@/lib/hr-daily-status", () => ({ loadStatusStaffing: vi.fn() }));
vi.mock("./actions", () => ({ fileDailyStatusAction: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};
const NO_RECORD_RE = /no current employment record/u;
const NO_DEPARTMENT_RE = /no department yet/u;
const REAL_DAY_RE = /real calendar day/u;
const SEND = "Sign and send daily status report";

function props(orgSlug: string, query: { date?: string; shift?: string } = {}) {
  return {
    params: Promise.resolve({ orgSlug }),
    searchParams: Promise.resolve(query),
  };
}

function employment(departmentId: string | null) {
  return {
    ok: true as const,
    employment: {
      department_id: departmentId,
      department_name: "Forecasting",
    } as never,
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations)
    .mockReset()
    .mockResolvedValue({ ok: true, organisations: [GAA] });
  vi.mocked(loadMyEmployment)
    .mockReset()
    .mockResolvedValue(employment("dept-1"));
  vi.mocked(loadStatusStaffing)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      staffing: {
        department_id: "dept-1",
        report_date: "2026-12-15",
        shift_code: "M",
        entries: [
          {
            user_id: "33333333-3333-4333-8333-333333333333",
            employee_name: "Ada Roberts",
            personnel_status: "UNCONFIRMED",
          },
        ],
      } as never,
    });
  vi.mocked(loadMySignature)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      signature: {
        version: "55555555-5555-4555-8555-555555555555",
        image_data_url: "data:image/png;base64,iVBORw0KGgo=",
        updated_at: "2026-12-01T10:00:00Z",
      },
    });
});

describe("daily status report (/<orgSlug>/forms/status)", () => {
  it("first asks for the day and shift, reading no roster", async () => {
    render(await DailyStatusPage(props("gaa")));
    expect(screen.getByLabelText("Day")).toBeInTheDocument();
    expect(screen.getByLabelText("Shift")).toBeInTheDocument();
    expect(loadStatusStaffing).not.toHaveBeenCalled();
  });

  it("starts on the person's own shift, or leaves the shift open", async () => {
    vi.useFakeTimers({
      now: new Date("2026-12-24T18:00:00Z"),
      toFake: ["Date"],
    });
    const byDay = { "2026-12-24": "E" };
    const read = { byDay, end: "2027-02-22", start: "2026-11-24" };
    vi.mocked(loadMyShifts).mockResolvedValue(read);
    const first = render(await DailyStatusPage(props("gaa")));
    expect(screen.getByLabelText("Day")).toHaveValue("2026-12-24");
    expect(screen.getByLabelText("Shift")).toHaveValue("E");
    expect(screen.getByLabelText("Shift")).toHaveAccessibleDescription(
      "Your own shift, from the published roster. Check the day and the shift before you continue."
    );
    first.unmount();
    vi.mocked(loadMyShifts).mockResolvedValue(null);
    render(await DailyStatusPage(props("gaa")));
    expect(screen.getByLabelText("Shift")).toHaveValue("");
    vi.useRealTimers();
  });

  it("says what is wrong with a bad day, reading no roster", async () => {
    render(
      await DailyStatusPage(props("gaa", { date: "2026-02-30", shift: "M" }))
    );
    expect(screen.getByRole("alert")).toHaveTextContent(REAL_DAY_RE);
    expect(loadStatusStaffing).not.toHaveBeenCalled();
  });

  it("shows the rostered people and the send button once picked", async () => {
    render(
      await DailyStatusPage(props("gaa", { date: "2026-12-15", shift: "M" }))
    );
    expect(loadStatusStaffing).toHaveBeenCalledWith(
      "tok-1",
      "dept-1",
      "2026-12-15",
      "M"
    );
    expect(screen.getByLabelText("Ada Roberts")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: SEND })).toBeEnabled();
  });

  it("shows the API's refusal of the roster read, not an empty form", async () => {
    vi.mocked(loadStatusStaffing).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "You cannot report for this department.",
    });
    render(
      await DailyStatusPage(props("gaa", { date: "2026-12-15", shift: "M" }))
    );
    expect(
      screen.getByText("You cannot report for this department.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  });

  it("alerts when the roster could not be loaded", async () => {
    vi.mocked(loadStatusStaffing).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(
      await DailyStatusPage(props("gaa", { date: "2026-12-15", shift: "M" }))
    );
    expect(screen.getByRole("alert")).toHaveTextContent("could not load");
  });

  it("disables sending without a saved signature", async () => {
    vi.mocked(loadMySignature).mockResolvedValue({ ok: true, signature: null });
    render(
      await DailyStatusPage(props("gaa", { date: "2026-12-15", shift: "M" }))
    );
    expect(screen.getByRole("button", { name: SEND })).toBeDisabled();
  });

  it("explains a missing employment or department", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-employed",
    });
    render(await DailyStatusPage(props("gaa")));
    expect(screen.getByText(NO_RECORD_RE)).toBeInTheDocument();
  });

  it("explains a missing department", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue(employment(null));
    render(await DailyStatusPage(props("gaa")));
    expect(screen.getByText(NO_DEPARTMENT_RE)).toBeInTheDocument();
  });

  it("refuses a foreign slug", async () => {
    render(await DailyStatusPage(props("x")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyEmployment).not.toHaveBeenCalled();
  });
});
