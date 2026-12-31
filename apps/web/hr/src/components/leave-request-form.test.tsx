import type { LeaveRequestPublic, LeaveType } from "@barrelsgd/api-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestLeaveAction } from "@/app/[orgSlug]/me/leave/actions";
import type {
  CoApproverChoices,
  SignatureChoice,
} from "@/components/leave-request-form";
import { LeaveRequestForm } from "@/components/leave-request-form";

vi.mock("@/app/[orgSlug]/me/leave/actions", () => ({
  requestLeaveAction: vi.fn(),
}));

const VERSION = "55555555-5555-4555-8555-555555555555";
const COLLEAGUE = "66666666-6666-4666-8666-666666666666";
const OTHER = "77777777-7777-4777-8777-777777777777";
const SAVED: SignatureChoice = {
  state: "saved",
  imageDataUrl: "data:image/png;base64,iVBORw0KGgo=",
  version: VERSION,
};
const READY: CoApproverChoices = {
  state: "ready",
  choices: [
    { name: "Ann Example", userId: COLLEAGUE },
    { name: "Ben Example", userId: OTHER },
  ],
};

function renderForm(
  props: {
    coApprovers?: CoApproverChoices;
    noteRequiredTypes?: LeaveType[];
    signature?: SignatureChoice;
    request?: LeaveRequestPublic;
    signatureHref?: string;
  } = {}
) {
  return render(
    <LeaveRequestForm
      coApprovers={props.coApprovers ?? READY}
      departmentName="Forecasting"
      noteRequiredTypes={props.noteRequiredTypes ?? ["OTHER", "JURY_DUTY"]}
      orgSlug="gaa"
      request={props.request}
      signature={props.signature ?? SAVED}
      signatureHref={props.signatureHref}
    />
  );
}

function fill(values: { type?: string; start?: string; end?: string }) {
  if (values.type) {
    fireEvent.change(screen.getByLabelText("Leave type"), {
      target: { value: values.type },
    });
  }
  if (values.start) {
    fireEvent.change(screen.getByLabelText("First day"), {
      target: { value: values.start },
    });
  }
  if (values.end) {
    fireEvent.change(screen.getByLabelText("Last day"), {
      target: { value: values.end },
    });
  }
}

function submit() {
  const form = screen
    .getByRole("button", { name: "Sign and send leave request" })
    .closest("form");
  if (!form) {
    throw new Error("The leave request form is missing");
  }
  fireEvent.submit(form);
}

beforeEach(() => {
  vi.mocked(requestLeaveAction).mockReset();
});

describe("LeaveRequestForm", () => {
  it("shows the person's department as text, not as a field", () => {
    renderForm();
    expect(screen.getByText("Forecasting")).toBeInTheDocument();
    expect(
      document.querySelector('[name="department_id"]')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Professional appointment" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Vacation" })
    ).toBeInTheDocument();
  });

  it("stops an end date before the start date without calling the server", async () => {
    renderForm();
    fill({ type: "VACATION", start: "2026-12-24", end: "2026-12-21" });
    submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The last day must be on or after the first day."
    );
    expect(requestLeaveAction).not.toHaveBeenCalled();
  });

  it("makes the note the required reason for jury duty", () => {
    renderForm();
    expect(screen.getByLabelText("Note (optional)")).not.toBeRequired();
    fill({ type: "JURY_DUTY" });
    expect(screen.getByLabelText("Reason")).toBeRequired();
    expect(
      screen.getByText("Enter the jury summons reference.")
    ).toBeInTheDocument();
  });

  it("takes which types need a reason from the API, not from a copy", () => {
    renderForm({ noteRequiredTypes: ["VACATION"] });
    fill({ type: "JURY_DUTY" });
    expect(screen.getByLabelText("Note (optional)")).not.toBeRequired();
    fill({ type: "VACATION" });
    expect(screen.getByLabelText("Reason")).toBeRequired();
  });

  it("shows the API's error and keeps the form", async () => {
    vi.mocked(requestLeaveAction).mockResolvedValue({
      status: "error",
      message: "Not enough vacation balance",
    });
    renderForm();
    fill({ type: "VACATION", start: "2026-12-21", end: "2026-12-24" });
    submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Not enough vacation balance"
    );
    expect(requestLeaveAction).toHaveBeenCalledTimes(1);
    const [orgSlug, , data] = vi.mocked(requestLeaveAction).mock.calls[0] ?? [];
    expect(orgSlug).toBe("gaa");
    expect((data as FormData).get("start_date")).toBe("2026-12-21");
    expect(
      screen.getByRole("button", { name: "Sign and send leave request" })
    ).toBeInTheDocument();
  });

  it("says Sending while the request is in flight, then that it waits for approval", async () => {
    let finish: (value: { status: "done"; message: string }) => void = () => {
      // replaced below
    };
    vi.mocked(requestLeaveAction).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    renderForm();
    fill({ type: "SICK", start: "2026-12-21", end: "2026-12-21" });
    submit();

    const sending = await screen.findByRole("button", { name: "Sending…" });
    // It keeps the focus, and a second press sends nothing.
    fireEvent.click(sending);
    expect(requestLeaveAction).toHaveBeenCalledTimes(1);
    finish({
      status: "done",
      message: "Your leave request was sent and is waiting for approval.",
    });
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "waiting for approval"
      )
    );
    expect(
      screen.getByRole("link", { name: "View my leave requests" })
    ).toHaveAttribute("href", "/gaa/me/leave");
  });

  it("starts from the returned request, counts again after a new date and keeps what was typed", async () => {
    vi.mocked(requestLeaveAction).mockResolvedValue({
      status: "error",
      message: "Refused",
    });
    renderForm({
      request: {
        days_requested: "4.00",
        end_date: "2026-12-24",
        id: "req-1",
        leave_type: "VACATION",
        reason: "Family trip",
        start_date: "2026-12-21",
        updated_at: "2026-12-10T10:00:00Z",
      } as never,
    });
    const days = screen.getByLabelText("Days requested (optional)");
    expect(days).toHaveValue(4);
    fill({ end: "2026-12-23" });
    expect(days).toHaveValue(null);
    submit();
    await screen.findByText("Refused");
    const [, , data] = vi.mocked(requestLeaveAction).mock.calls[0] ?? [];
    expect(Object.fromEntries(data as FormData)).toMatchObject({
      days_requested: "",
      end_date: "2026-12-23",
      leave_type: "VACATION",
      note: "Family trip",
      request_id: "req-1",
      shown_at: "2026-12-10T10:00:00Z",
      start_date: "2026-12-21",
    });
    expect(screen.getByLabelText("Last day")).toHaveValue("2026-12-23");
  });

  it("sends the saved signature version, the consent and the ticked co-approvers", async () => {
    vi.mocked(requestLeaveAction).mockResolvedValue({
      status: "error",
      message: "Refused",
    });
    renderForm();
    expect(screen.getByAltText("Your saved signature")).toBeInTheDocument();
    const consent = screen.getByLabelText(
      "I sign this leave request with my saved signature."
    );
    expect(consent).toBeRequired();
    fill({ type: "VACATION", start: "2026-12-21", end: "2026-12-24" });
    fireEvent.click(consent);
    fireEvent.click(screen.getByLabelText("Ann Example"));
    submit();

    await waitFor(() => expect(requestLeaveAction).toHaveBeenCalledTimes(1));
    const [, , data] = vi.mocked(requestLeaveAction).mock.calls[0] ?? [];
    const sent = data as FormData;
    expect(sent.get("signature_version")).toBe(VERSION);
    expect(sent.get("sign_consent")).toBe("on");
    expect(sent.getAll("co_approver_user_ids")).toEqual([COLLEAGUE]);
  });

  it("cannot send without a saved signature and links to where one is saved", () => {
    renderForm({
      signature: { state: "missing" },
      signatureHref: "/gaa/me/signature",
    });
    expect(
      screen.getByRole("button", { name: "Sign and send leave request" })
    ).toBeDisabled();
    expect(
      screen.getByRole("link", { name: "Save your signature" })
    ).toHaveAttribute("href", "/gaa/me/signature");
    expect(
      document.querySelector('[name="signature_version"]')
    ).not.toBeInTheDocument();
  });

  it("cannot send when the signature could not be read", () => {
    renderForm({ signature: { state: "unavailable" } });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your saved signature"
    );
    expect(
      screen.getByRole("button", { name: "Sign and send leave request" })
    ).toBeDisabled();
  });

  it("offers no co-approver boxes when the list is refused, failed or empty", () => {
    const cases: [CoApproverChoices, string][] = [
      [{ state: "not-granted" }, "You cannot choose co-approvers here."],
      [{ state: "unavailable" }, "We could not load your colleagues just now."],
      [
        { state: "ready", choices: [] },
        "No colleagues in your department to choose.",
      ],
    ];
    for (const [coApprovers, text] of cases) {
      const { unmount } = renderForm({ coApprovers });
      expect(screen.getByText(text, { exact: false })).toBeInTheDocument();
      expect(
        document.querySelector('[name="co_approver_user_ids"]')
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Sign and send leave request" })
      ).toBeEnabled();
      unmount();
    }
  });
});
