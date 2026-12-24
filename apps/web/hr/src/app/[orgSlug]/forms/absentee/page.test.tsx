import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyShifts } from "@/lib/hr-my-shifts";
import { loadMySignature } from "@/lib/hr-my-signature";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import AbsenteeReportPage from "./page";

vi.mock("@/env", () => ({
  env: { GAA_ADMIN_APP_URL: "https://portal.example.test" },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/lib/hr-my-signature", () => ({ loadMySignature: vi.fn() }));
vi.mock("@/lib/hr-my-shifts", () => ({
  loadMyShifts: vi.fn(async () => ({
    byDay: { "2026-12-24": "M" },
    end: "2027-02-22",
    start: "2026-11-24",
  })),
}));
vi.mock("./actions", () => ({ fileAbsenteeReportAction: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};
const NO_RECORD_RE = /no current employment record/u;
const NO_DEPARTMENT_RE = /no department yet/u;
const SEND = "Sign and send absentee report";

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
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
  vi.mocked(loadMyEmployment).mockReset();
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

describe("absentee report (/<orgSlug>/forms/absentee)", () => {
  it("shows the form with the person's own department", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue(employment("dept-1"));
    render(await AbsenteeReportPage(params("gaa")));

    expect(loadMyEmployment).toHaveBeenCalledWith("tok-1", GAA.id);
    expect(
      screen.getByRole("heading", { name: "Absentee report" })
    ).toBeInTheDocument();
    expect(screen.getByText("Forecasting")).toBeInTheDocument();
    expect(screen.getByLabelText("Day of the absence")).toBeRequired();
    expect(screen.getByLabelText("Reason")).toBeRequired();
    expect(screen.getByRole("button", { name: SEND })).toBeEnabled();
    expect(
      screen.getByRole("link", { name: "Back to HR forms" })
    ).toHaveAttribute("href", "/gaa/forms");
  });

  it("starts on today in Grenada with the person's own rostered shift", async () => {
    vi.setSystemTime(new Date("2026-12-25T02:00:00Z"));
    vi.mocked(loadMyEmployment).mockResolvedValue(employment("dept-1"));
    render(await AbsenteeReportPage(params("gaa")));
    expect(loadMyShifts).toHaveBeenCalledWith("tok-1", "2026-12-24");
    expect(screen.getByLabelText("Day of the absence")).toHaveValue(
      "2026-12-24"
    );
    expect(
      screen.getByLabelText("Shift you were due to work (optional)")
    ).toHaveValue("M");
    vi.useRealTimers();
  });

  it("refuses a slug outside the person's organisations without reading anything", async () => {
    render(await AbsenteeReportPage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(loadMySignature).not.toHaveBeenCalled();
  });

  it("links to the portal profile and disables sending when no signature is saved", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue(employment("dept-1"));
    vi.mocked(loadMySignature).mockResolvedValue({ ok: true, signature: null });
    render(await AbsenteeReportPage(params("gaa")));

    expect(
      screen.getByRole("link", { name: "Save it in your staff portal profile" })
    ).toHaveAttribute(
      "href",
      "https://portal.example.test/profile?tab=signature"
    );
    expect(screen.getByRole("button", { name: SEND })).toBeDisabled();
  });

  it("shows an alert and no send button when the signature read fails", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue(employment("dept-1"));
    vi.mocked(loadMySignature).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await AbsenteeReportPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your saved signature"
    );
    expect(screen.getByRole("button", { name: SEND })).toBeDisabled();
  });

  it("shows no form for no record, no department, no grant or a failed read", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-employed",
    });
    const first = render(await AbsenteeReportPage(params("gaa")));
    expect(screen.getByText(NO_RECORD_RE)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    first.unmount();

    vi.mocked(loadMyEmployment).mockResolvedValue(employment(null));
    const second = render(await AbsenteeReportPage(params("gaa")));
    expect(screen.getByText(NO_DEPARTMENT_RE)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    second.unmount();

    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    const third = render(await AbsenteeReportPage(params("gaa")));
    expect(
      screen.getByText(
        "You cannot file an absentee report in this organisation."
      )
    ).toBeInTheDocument();
    third.unmount();

    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await AbsenteeReportPage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your employment record"
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
