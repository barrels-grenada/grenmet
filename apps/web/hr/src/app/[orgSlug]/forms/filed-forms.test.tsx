import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PermissionLoad } from "@/lib/hr-access";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { loadStatusStaffing } from "@/lib/hr-daily-status";
import {
  findAbsence,
  findExchange,
  loadMyAbsences,
  loadMyExchanges,
  loadStatusReport,
  loadStatusReports,
} from "@/lib/hr-filed-forms";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMySignature } from "@/lib/hr-my-signature";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import ChangeAbsenteePage from "./absentee/[formId]/page";
import NewAbsenteePage from "./absentee/new/page";
import AbsenteeListPage from "./absentee/page";
import ChangeExchangePage from "./shift-exchange/[formId]/page";
import NewExchangePage from "./shift-exchange/new/page";
import ExchangeListPage from "./shift-exchange/page";
import ChangeStatusPage from "./status/[formId]/page";
import NewStatusPage from "./status/new/page";
import StatusListPage from "./status/page";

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
vi.mock("@/lib/hr-access", async (original) => ({
  ...(await original<typeof import("@/lib/hr-access")>()),
  loadMyPermissionKeys: vi.fn(),
}));
vi.mock("@/lib/hr-co-approvers", () => ({ loadCoApproverChoices: vi.fn() }));
vi.mock("@/lib/hr-daily-status", () => ({ loadStatusStaffing: vi.fn() }));
vi.mock("@/lib/hr-filed-forms", () => ({
  FORMS_PAGE_SIZE: 20,
  findAbsence: vi.fn(),
  findExchange: vi.fn(),
  loadMyAbsences: vi.fn(),
  loadMyExchanges: vi.fn(),
  loadStatusReport: vi.fn(),
  loadStatusReports: vi.fn(),
}));
vi.mock("./actions", () => ({ deleteDraftAction: vi.fn() }));
vi.mock("./absentee/actions", () => ({ saveAbsenteeAction: vi.fn() }));
vi.mock("./shift-exchange/actions", () => ({ saveExchangeAction: vi.fn() }));
vi.mock("./status/actions", () => ({ saveStatusAction: vi.fn() }));

const ME = "22222222-2222-4222-8222-222222222222";
const COLLEAGUE = "33333333-3333-4333-8333-333333333333";
const FORM = "44444444-4444-4444-8444-444444444444";
const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Grenada Airports Authority",
  scope: "SELF" as "ALL" | "SELF",
  slug: "gaa",
};
const FINISH = /^Finish and send/u;
const SIGNED = /^Signed copy/u;
const SEND = /^Sign and send/u;
const CANNOT = /cannot be changed here/u;
const MOVED = /no longer work in/u;
const NO_RECORD = /no current employment record/u;
const NO_DEPARTMENT = /no department yet/u;
const OFF_ROSTER = /Not on the published roster/u;

const SAYS_WAS_SENT_AND_IS_WAITING = /was sent and is waiting/u;
const SAYS_MAY_NOT_SEE_THESE_FORMS = /may not see these forms/u;
const SAYS_WHO_WAS_ABSENT = /^Who was absent/u;
const SAYS_NO_ONE_ELSE_IN_FORECASTING = /no one else in Forecasting/u;
const SAYS_CAME_BACK_TO_YOU_WHICH_SHIFT = /came back to you: Which shift/u;
const SAYS_NOT_KEPT = /draft does not keep your co-approvers/u;
const SAYS_SHIFT_DUE = /^Shift that was due/u;
const SAYS_SWAP_WITH = /^Swap with/u;

const list = (query: { done?: string; page?: string } = {}, slug = "gaa") => ({
  params: Promise.resolve({ orgSlug: slug }),
  searchParams: Promise.resolve(query),
});
const blank = (query: { date?: string; shift?: string } = {}) => ({
  params: Promise.resolve({ orgSlug: "gaa" }),
  searchParams: Promise.resolve(query),
});
const one = (formId = FORM, query: { date?: string; shift?: string } = {}) => ({
  params: Promise.resolve({ formId, orgSlug: "gaa" }),
  searchParams: Promise.resolve(query),
});
const holds = (data: unknown[]) =>
  ({ ok: true, value: { count: data.length, data } }) as never;
const found = (value: unknown) => ({ ok: true, value }) as never;

function works(departmentId: string | null, scope: "ALL" | "SELF" = "SELF") {
  vi.mocked(loadMyEmployment).mockResolvedValue({
    employment: {
      department_id: departmentId,
      department_name: "Forecasting",
    } as never,
    ok: true,
  });
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [{ ...GAA, scope }],
  });
}

/** What the person may do; `everyone` is the reporting of absences for the whole organisation. */
function reports(everyone = false, extra: Partial<PermissionLoad> = {}) {
  const keys = new Set(["absentee.report.create"]);
  vi.mocked(loadMyPermissionKeys).mockResolvedValue({
    forEveryone: everyone ? keys : new Set(),
    keys,
    ok: true,
    ...extra,
  } as PermissionLoad);
}

beforeEach(() => {
  vi.clearAllMocks();
  works("met");
  reports();
  vi.mocked(loadCoApproverChoices).mockResolvedValue({
    choices: [{ name: "Bo Charles", userId: COLLEAGUE }],
    ok: true,
  });
  vi.mocked(loadMySignature).mockResolvedValue({
    ok: true,
    signature: {
      image_data_url: "data:image/png;base64,iVBORw0KGgo=",
      updated_at: "2026-12-01T10:00:00Z",
      version: "55555555-5555-4555-8555-555555555555",
    },
  });
  vi.mocked(loadStatusStaffing).mockResolvedValue({
    ok: true,
    staffing: {
      entries: [
        {
          employee_name: "Bo Charles",
          personnel_status: "UNCONFIRMED",
          user_id: COLLEAGUE,
        },
      ],
    } as never,
  });
});

const ABSENCE = {
  absence_end_time: null,
  absence_start_time: null,
  department_id: "met",
  id: FORM,
  reason: "TIME_OFF",
  report_date: "2026-12-15",
  status: "RETURNED",
  submitted_by_user_id: ME,
  updated_at: "t1",
  user_id: ME,
};
const EXCHANGE = {
  counterpart_user_id: COLLEAGUE,
  department_id: "met",
  id: FORM,
  requesting_user_id: ME,
  source_date: "2026-12-15",
  source_shift_code: "M",
  status: "DRAFT",
  target_date: "2026-12-16",
  target_shift_code: "N",
  updated_at: "t1",
};
const REPORT = {
  all_personnel_reported_on_time: false,
  department_id: "met",
  id: FORM,
  report_date: "2026-12-15",
  shift_code: "AM",
  status: "DRAFT",
  submitted_by_user_id: ME,
  updated_at: "t1",
};

describe("lists", () => {
  it("shows own absences, and those reported for a colleague", async () => {
    vi.mocked(loadMyAbsences).mockResolvedValue(
      holds([
        { ...ABSENCE, returned_reason: "Which shift?" },
        {
          ...ABSENCE,
          absence_end_time: "06:00",
          absence_start_time: "22:00",
          id: "x",
          signed_document_id: "doc-1",
          status: "APPROVED",
          submitted_at: "2026-12-16T01:00:00Z",
          user_id: COLLEAGUE,
        },
      ])
    );
    render(await AbsenteeListPage(list({ done: "sent" })));
    expect(loadMyAbsences).toHaveBeenCalledWith("tok-1", GAA.id, 1);
    expect(screen.getByText(SAYS_WAS_SENT_AND_IS_WAITING)).toBeInTheDocument();
    const [returned, about] = screen.getAllByRole("listitem");
    expect(returned).toHaveTextContent("Reason returned: Which shift?");
    expect(
      within(returned as HTMLElement).getByRole("link", { name: FINISH })
    ).toHaveAttribute("href", `/gaa/forms/absentee/${FORM}`);
    expect(about).toHaveTextContent("About Bo Charles");
    expect(about).toHaveTextContent("22:00 to 06:00");
    // 9 PM in Grenada is still the day before.
    expect(about).toHaveTextContent("Sent on 15 December 2026");
    expect(
      within(about as HTMLElement).queryByRole("link", { name: FINISH })
    ).toBeNull();
    expect(
      within(about as HTMLElement).getByRole("link", { name: SIGNED })
    ).toHaveAttribute("href", "/gaa/me/signed-documents/doc-1/pdf");
  });

  it("tells own exchanges from requests to the person", async () => {
    vi.mocked(loadMyExchanges).mockResolvedValue(
      holds([
        EXCHANGE,
        {
          ...EXCHANGE,
          counterpart_user_id: ME,
          id: "x",
          requesting_user_id: "gone",
          status: "RETURNED",
        },
      ])
    );
    render(await ExchangeListPage(list()));
    const [own, theirs] = screen.getAllByRole("listitem");
    expect(own).toHaveTextContent("Exchange with Bo Charles");
    expect(theirs).toHaveTextContent("Request from a colleague");
    expect(screen.getAllByRole("link", { name: FINISH })).toHaveLength(1);
  });

  it("offers only the writer to finish a status report", async () => {
    vi.mocked(loadStatusReports).mockResolvedValue(
      holds([REPORT, { ...REPORT, id: "x", submitted_by_user_id: COLLEAGUE }])
    );
    render(await StatusListPage(list()));
    const [own, other] = screen.getAllByRole("listitem");
    expect(own).toHaveTextContent("15 December 2026, Morning (M)");
    expect(other).toHaveTextContent("Written by a colleague");
    expect(screen.getAllByRole("link", { name: FINISH })).toHaveLength(1);
  });

  it("says when there is nothing, no right, or no answer", async () => {
    vi.mocked(loadMyAbsences).mockResolvedValue(holds([]));
    const empty = render(await AbsenteeListPage(list({ done: "x" })));
    expect(screen.getByText("Nothing here yet.")).toBeInTheDocument();
    empty.unmount();
    vi.mocked(loadMyAbsences).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    const refused = render(await AbsenteeListPage(list()));
    expect(screen.getByText(SAYS_MAY_NOT_SEE_THESE_FORMS)).toBeInTheDocument();
    refused.unmount();
    vi.mocked(loadMyAbsences).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await AbsenteeListPage(list()));
    expect(screen.getByRole("alert")).toHaveTextContent("could not load");
  });

  it("reads nothing for an organisation that is not the person's", async () => {
    render(await AbsenteeListPage(list({}, "other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyAbsences).not.toHaveBeenCalled();
  });
});

describe("new forms", () => {
  it("asks who was absent only somebody who may report others", async () => {
    const own = render(await NewAbsenteePage(blank()));
    expect(screen.getByText("Forecasting")).toBeInTheDocument();
    expect(screen.queryByLabelText(SAYS_WHO_WAS_ABSENT)).toBeNull();
    expect(screen.getByRole("button", { name: SEND })).toBeEnabled();
    own.unmount();
    // A role over others alone, as a supervisor has, does not cover reporting them.
    works("met", "ALL");
    const supervisor = render(await NewAbsenteePage(blank()));
    expect(screen.queryByLabelText(SAYS_WHO_WAS_ABSENT)).toBeNull();
    supervisor.unmount();
    reports(true);
    const all = render(await NewAbsenteePage(blank()));
    expect(screen.getByLabelText(SAYS_WHO_WAS_ABSENT)).toHaveValue(ME);
    all.unmount();
    reports(false, { superuser: true });
    render(await NewAbsenteePage(blank()));
    expect(screen.getByLabelText(SAYS_WHO_WAS_ABSENT)).toBeInTheDocument();
  });

  it("says that a draft does not keep the co-approvers", async () => {
    render(await NewAbsenteePage(blank()));
    expect(screen.getByText(SAYS_NOT_KEPT)).toBeVisible();
  });

  it("keeps a draft possible without a saved signature", async () => {
    vi.mocked(loadMySignature).mockResolvedValue({ ok: true, signature: null });
    render(await NewExchangePage(blank()));
    expect(screen.getByRole("button", { name: SEND })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(
      screen.getByRole("button", { name: "Save as a draft" })
    ).toBeEnabled();
    expect(
      screen.getByRole("link", { name: "Save your signature" })
    ).toHaveAttribute("href", "/gaa/me/signature");
  });

  it("needs a colleague to swap with", async () => {
    vi.mocked(loadCoApproverChoices).mockResolvedValue({
      choices: [],
      ok: true,
    });
    const nobody = render(await NewExchangePage(blank()));
    expect(
      screen.getByText(SAYS_NO_ONE_ELSE_IN_FORECASTING)
    ).toBeInTheDocument();
    nobody.unmount();
    vi.mocked(loadCoApproverChoices).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await NewExchangePage(blank()));
    expect(screen.getByRole("alert")).toHaveTextContent("your colleagues");
  });

  it("asks for the day and shift before it reads a roster", async () => {
    const first = render(await NewStatusPage(blank()));
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    first.unmount();
    const bad = render(
      await NewStatusPage(blank({ date: "2026-02-30", shift: "M" }))
    );
    expect(screen.getByRole("alert")).toHaveTextContent("real calendar day");
    expect(loadStatusStaffing).not.toHaveBeenCalled();
    bad.unmount();
    render(await NewStatusPage(blank({ date: "2026-12-15", shift: "M" })));
    expect(screen.getByRole("combobox", { name: "Bo Charles" })).toHaveValue(
      "UNCONFIRMED"
    );
    expect(screen.getByRole("button", { name: SEND })).toBeEnabled();
  });

  it("shows why a roster cannot be read", async () => {
    vi.mocked(loadStatusStaffing).mockResolvedValue({
      message: "Status report department access denied",
      ok: false,
      reason: "refused",
    });
    render(await NewStatusPage(blank({ date: "2026-12-15", shift: "M" })));
    expect(screen.getByRole("alert")).toHaveTextContent("access denied");
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  });

  it("explains a missing employment or department", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-employed",
    });
    const none = render(await NewStatusPage(blank()));
    expect(screen.getByText(NO_RECORD)).toBeInTheDocument();
    none.unmount();
    works(null);
    render(await NewAbsenteePage(blank()));
    expect(screen.getByText(NO_DEPARTMENT)).toBeInTheDocument();
  });
});

describe("finishing a form", () => {
  it("opens a returned absence with its reason and no way to delete it", async () => {
    vi.mocked(findAbsence).mockResolvedValue(
      found({ ...ABSENCE, returned_reason: "Which shift?" })
    );
    render(await ChangeAbsenteePage(one()));
    expect(screen.getByText(SAYS_CAME_BACK_TO_YOU_WHICH_SHIFT)).toBeVisible();
    expect(screen.getByLabelText("Reason")).toHaveValue("TIME_OFF");
    expect(screen.queryByRole("button", { name: "Delete draft" })).toBeNull();
  });

  it("keeps the colleague it is about, also when they left", async () => {
    vi.mocked(findAbsence).mockResolvedValue(
      found({ ...ABSENCE, user_id: "gone" })
    );
    render(await ChangeAbsenteePage(one()));
    expect(screen.getByLabelText(SAYS_WHO_WAS_ABSENT)).toHaveValue("gone");
  });

  it("empties the shift of the old day when the day changes", async () => {
    vi.mocked(findAbsence).mockResolvedValue(
      found({ ...ABSENCE, expected_shift_code: "N" })
    );
    render(await ChangeAbsenteePage(one()));
    const shift = screen.getByLabelText(SAYS_SHIFT_DUE);
    const day = screen.getByLabelText("Day of the absence");
    expect(shift).toHaveValue("N");
    fireEvent.change(day, { target: { value: "2026-12-16" } });
    expect(shift).toHaveValue("");
    // What is typed for the new day stays, also the same shift.
    fireEvent.change(shift, { target: { value: "N" } });
    fireEvent.change(day, { target: { value: "2026-12-17" } });
    expect(shift).toHaveValue("N");
  });

  it("opens a draft of an exchange, which can be deleted", async () => {
    vi.mocked(findExchange).mockResolvedValue(found(EXCHANGE));
    render(await ChangeExchangePage(one()));
    expect(screen.getByLabelText(SAYS_SWAP_WITH)).toHaveValue(COLLEAGUE);
    expect(
      screen.getByRole("button", { name: "Delete draft" })
    ).toBeInTheDocument();
  });

  it("opens a status report with its own shift and people", async () => {
    vi.mocked(loadStatusReport).mockResolvedValue(
      found({
        entries: [
          { employee_name: "Cy", personnel_status: "LATE", user_id: "cy" },
        ],
        report: REPORT,
      })
    );
    const own = render(await ChangeStatusPage(one()));
    expect(loadStatusStaffing).toHaveBeenCalledWith(
      "tok-1",
      "met",
      "2026-12-15",
      "M"
    );
    expect(screen.getByLabelText("Cy")).toHaveValue("LATE");
    expect(screen.getByText(OFF_ROSTER)).toBeInTheDocument();
    expect(screen.getAllByRole("radio", { checked: true })).toHaveLength(1);
    own.unmount();
    render(
      await ChangeStatusPage(one(FORM, { date: "2026-12-16", shift: "N" }))
    );
    expect(screen.queryByLabelText("Cy")).toBeNull();
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ["sent", { status: "SUBMITTED" }, CANNOT],
    ["of somebody else", { submitted_by_user_id: COLLEAGUE }, CANNOT],
    ["of an earlier department", { department_id: "ops" }, MOVED],
  ])("does not open one %s", async (_name, overrides, message) => {
    vi.mocked(findAbsence).mockResolvedValue(
      found({ ...ABSENCE, ...overrides })
    );
    render(await ChangeAbsenteePage(one()));
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  });

  it("asks nothing for an address that is no form, and says a failed read", async () => {
    const odd = render(await ChangeAbsenteePage(one("..")));
    expect(findAbsence).not.toHaveBeenCalled();
    expect(screen.getByText(CANNOT)).toBeInTheDocument();
    odd.unmount();
    vi.mocked(findAbsence).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await ChangeAbsenteePage(one()));
    expect(screen.getByRole("alert")).toHaveTextContent("could not load");
  });
});
