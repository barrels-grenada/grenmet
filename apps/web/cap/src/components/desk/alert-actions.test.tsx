import { SIGN_IN_OPEN_EVENT } from "@barrelsgd/admin-kit/lib/session-lock";
import type { CapAlertPublic, CapInfoPublic } from "@barrelsgd/api-client";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeskPermissions } from "@/lib/desk/permissions";
import { deskAlert, deskInfo } from "@/test/desk-alert.fixture";

const router = { push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const api = vi.hoisted(() => ({
  capApproveAlert: vi.fn(),
  capCancelAlert: vi.fn(),
  capEmergencyPublishAlert: vi.fn(),
  capExpireAlert: vi.fn(),
  capGetAlert: vi.fn(),
  capIssueAlertUpdate: vi.fn(),
  capPublishAlert: vi.fn(),
  capRecordAlertReview: vi.fn(),
  capSubmitAlert: vi.fn(),
  capValidateAlert: vi.fn(),
}));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  ...api,
}));

import { AlertActions } from "./alert-actions";

const IMPORTED_NOTICE = /This alert was imported/u;
const SCHEMA_REFUSED = /Not published: the CAP XML does not follow/u;
const NOT_A_DATE = /not a valid date/u;
const ONLY_ALL_CLEAR = /^All clear$/u;
const NOT_A_CAP_VALUE = /severity Critical is not a CAP value/u;
const IMPORT_TICK = /checked this imported alert/u;
const SELF_APPROVED_REVIEWED = /Self-approved, then reviewed/u;
const PATTERN_7 = /A public CAP Cancel message was issued/u;
/** The tick: plain words for a step inside the service, the facts for a real one. */
const CHECKED = /^I have checked this warning$|^This is real\. /u;
const PRACTICE = "Practice: nobody is notified";
const LIVE = "This goes to the public now";
const NOT_SHOWN = "Not shown to the public";
const FIX_FIRST = "Fix the problems above first";
const APPROVAL_FIRST = /Needs approval first/u;
const COLLEAGUE_MUST = /a colleague must approve it/u;
const COLLEAGUE_LATER = /colleague reviews it afterwards/u;
const REASON = /Why it cannot wait/u;
const CHANGED_STOPS = /it does not go out and you can read the new text/u;
const MAY_SKIP =
  /within 3 seconds, or cannot compare it, only the warning service checks/u;
const NOBODY =
  /within 3 seconds, or cannot compare it, nobody checks this: read the warning once more/u;
const EMERGENCY_OUT = /Published without approval/u;
const CHANGED_AFTER = /This warning was changed after you opened it/u;
const COULD_NOT_CHECK = /could not check whether the warning was changed/u;
const NOTE = /^Note/u;
const NEXT = /^Next: /u;
const GETS_ALL_CLEAR = /The public gets: All clear, Saint Andrew, from /u;
const NOTE_NOT_RECORDED = /note is not recorded with an emergency publish/u;
const PUBLIC_CANCEL = /public CAP Cancel message/u;
const REASON_AS_TYPED = /Issued in error No rain fell/u;
const AUTHOR = "author-id";
const GAP_FROM_API =
  "The warning it replaces ends when this Update is published. Until 2026-11-01T22:00Z neither of them is in effect.";
const GAP =
  "The warning it replaces ends when you publish. Until 1 Nov 2026, 18:00 AST neither of them is in effect.";
const NEITHER = /neither of them is in effect/u;
const NO_ANSWER_YET = /The check has not answered yet/u;
const NO_CHECK = /The check could not run, so its problems are not shown/u;

const ALL: DeskPermissions = {
  approve: true,
  areasManage: true,
  cancel: true,
  create: true,
  deliveryRetry: true,
  disseminationRecord: true,
  edit: true,
  emergencyPublish: true,
  escalate: true,
  expire: true,
  feedDelete: true,
  feedsManage: true,
  importAlert: true,
  integrationsRead: true,
  libraryApprove: true,
  libraryManage: true,
  postEventRecord: true,
  publish: true,
  read: true,
  review: true,
  settingsManage: true,
  submit: true,
  webhooksManage: true,
};

function ok<T>(value: T) {
  return { unwrap: () => Promise.resolve(value) };
}

function refused(status: number, detail: unknown, code?: string) {
  const error = Object.assign(new Error("failed"), {
    data: { code, detail },
    name: "ResponseError",
    status,
  });
  return { unwrap: () => Promise.reject(error) };
}

function noAnswer() {
  return { unwrap: () => Promise.reject(new TypeError("fetch failed")) };
}

function snapshot(schemaMismatch: string | null = null) {
  return {
    alert: deskAlert({ lifecycle_state: "PUBLISHED" }),
    snapshot: { schema_mismatch: schemaMismatch },
  };
}

/** The author's own warning, under a policy that lets them approve it. */
function own(overrides: Partial<CapAlertPublic> = {}) {
  return deskAlert({ self_approval_allowed: true, ...overrides });
}

function show(
  alert: CapAlertPublic,
  permissions: DeskPermissions = ALL,
  userId = "someone-else"
) {
  // The read before the first call finds the warning as it is on the page.
  api.capGetAlert.mockReturnValueOnce(ok(alert));
  return render(
    <AlertActions alert={alert} permissions={permissions} userId={userId} />
  );
}

/** Waits for the automatic check, then opens the button's dialog. */
async function open(name: string) {
  const button = await screen.findByRole("button", { name });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  return within(await screen.findByRole("alertdialog"));
}

/** One button, one tick, one button. */
async function take(name: string, confirmName: string) {
  const dialog = await open(name);
  fireEvent.click(dialog.getByRole("checkbox", { name: CHECKED }));
  fireEvent.click(dialog.getByRole("button", { name: confirmName }));
}

async function confirm(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

/** The three calls of "Approve and publish", all accepted. */
function acceptAll() {
  api.capSubmitAlert.mockReturnValue(ok(own({ lifecycle_state: "SUBMITTED" })));
  api.capApproveAlert.mockReturnValue(
    ok(own({ lifecycle_state: "APPROVED", self_approved: true }))
  );
  api.capPublishAlert.mockReturnValue(ok(snapshot()));
}

beforeEach(() => {
  vi.resetAllMocks();
  api.capValidateAlert.mockReturnValue(
    ok({ errors: [], is_valid: true, warnings: ["Check affected areas."] })
  );
  api.capGetAlert.mockReturnValue(ok(deskAlert()));
});

describe("the check", () => {
  it("runs by itself when a saved warning opens, with no Validate button", async () => {
    show(deskAlert());
    expect(await screen.findByText("Validation passed.")).toBeVisible();
    expect(screen.getByText("Warning: Check affected areas.")).toBeVisible();
    expect(api.capValidateAlert).toHaveBeenCalledWith({
      path: { alert_id: deskAlert().id },
    });
    expect(screen.queryByRole("button", { name: "Validate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("speaks a forecaster's words on the page and in the dialog", async () => {
    const words = "No product chosen: Outlook, Watch or Warning.";
    api.capValidateAlert.mockReturnValue(
      ok({
        errors: [],
        is_valid: true,
        warnings: ["info[1] has no GMS product (Outlook, Watch, Warning)"],
      })
    );
    show(own(), ALL, AUTHOR);
    expect(await screen.findByText(`Warning: ${words}`)).toBeVisible();
    const dialog = await open("Approve and publish");
    expect(dialog.getByText(words)).toBeVisible();
    expect(document.body).not.toHaveTextContent("info[");
  });

  it("says before publishing that an Update leaves a time without a warning, and holds nothing back", async () => {
    acceptAll();
    api.capValidateAlert.mockReturnValue(
      ok({ errors: [], is_valid: true, warnings: [GAP_FROM_API] })
    );
    show(own({ lifecycle_state: "APPROVED" }), ALL, AUTHOR);
    expect(await screen.findByText(`Warning: ${GAP}`)).toBeVisible();
    const dialog = await open("Publish");
    expect(dialog.getByText(GAP)).toBeVisible();
    fireEvent.click(dialog.getByRole("checkbox", { name: CHECKED }));
    expect(
      dialog.getByRole("button", { name: "Publish real warning" })
    ).toBeEnabled();
  });

  it("runs again after the state changes", async () => {
    const { rerender } = show(deskAlert());
    await screen.findByText("Validation passed.");
    rerender(
      <AlertActions
        alert={deskAlert({
          lifecycle_state: "SUBMITTED",
          updated_at: "2026-11-01T11:05:00Z",
        })}
        permissions={ALL}
        userId="someone-else"
      />
    );
    await waitFor(() => expect(api.capValidateAlert).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Validation passed.")).toBeVisible();
  });

  it("lists the problems, keeps the steps off with a reason, and can check again", async () => {
    api.capValidateAlert.mockReturnValue(
      ok({ errors: ["Expires is missing"], is_valid: false, warnings: [] })
    );
    show(own(), ALL, AUTHOR);
    expect(await screen.findByText("Error: Expires is missing")).toBeVisible();
    const main = screen.getByRole("button", { name: "Approve and publish" });
    expect(main).toBeDisabled();
    expect(main).toHaveAccessibleDescription(FIX_FIRST);
    expect(screen.getByText(FIX_FIRST)).toBeVisible();

    api.capValidateAlert.mockReturnValue(
      ok({ errors: [], is_valid: true, warnings: [] })
    );
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("Validation passed.");
    expect(main).toBeEnabled();
  });

  it("says a draft with the retired product cannot go out before anyone approves it", async () => {
    const sentence =
      "This draft still has the retired product Advisory. Open Edit draft, choose Outlook, Watch or Warning, and save, or ask a colleague who can edit.";
    api.capValidateAlert.mockReturnValue(
      ok({ errors: [sentence], is_valid: false, warnings: [] })
    );
    show(own(), ALL, AUTHOR);
    expect(await screen.findByText(`Error: ${sentence}`)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Approve and publish" })
    ).toBeDisabled();
  });

  it("announces a check that could not run and offers it again", async () => {
    api.capValidateAlert.mockReturnValue(noAnswer());
    show(deskAlert());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The check could not run."
    );
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Request review" })
    ).toBeDisabled();
  });

  it("offers Check again once the result is old", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show(deskAlert());
      await screen.findByText("Validation passed.");
      expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 1000);
      expect(
        await screen.findByRole("button", { name: "Check again" })
      ).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not run for a warning that is already out", () => {
    show(deskAlert({ lifecycle_state: "PUBLISHED" }));
    expect(api.capValidateAlert).not.toHaveBeenCalled();
  });
});

describe("the author publishes their own warning", () => {
  it("shows one main button and makes the three calls in order", async () => {
    acceptAll();
    show(own(), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");

    expect(await screen.findByText("Published.")).toBeVisible();
    const path = { alert_id: deskAlert().id };
    expect(api.capSubmitAlert).toHaveBeenCalledExactlyOnceWith({
      body: { expected_content_version: "version-1", note: null },
      path,
    });
    expect(api.capApproveAlert).toHaveBeenCalledExactlyOnceWith({
      body: { expected_content_version: "version-1", note: null },
      path,
    });
    expect(api.capPublishAlert).toHaveBeenCalledExactlyOnceWith({
      body: {
        confirm_imported: false,
        expected_content_version: "version-1",
        note: null,
      },
      path,
    });
    const order = [
      api.capSubmitAlert,
      api.capApproveAlert,
      api.capPublishAlert,
    ].map((call) => call.mock.invocationCallOrder[0] ?? 0);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(api.capEmergencyPublishAlert).not.toHaveBeenCalled();
    expect(router.refresh).toHaveBeenCalled();
  });

  it("needs the tick, and says so", async () => {
    show(own(), ALL, AUTHOR);
    const dialog = await open("Approve and publish");
    const go = dialog.getByRole("button", { name: "Publish real warning" });
    expect(go).toBeDisabled();
    expect(go).toHaveAccessibleDescription("Tick the box first");
    fireEvent.click(dialog.getByRole("checkbox", { name: CHECKED }));
    expect(go).toBeEnabled();
    expect(api.capSubmitAlert).not.toHaveBeenCalled();
  });

  it("forgets the tick when the dialog is closed", async () => {
    show(own(), ALL, AUTHOR);
    const first = await open("Approve and publish");
    fireEvent.click(first.getByRole("checkbox", { name: CHECKED }));
    fireEvent.click(first.getByRole("button", { name: "Go back" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const second = await open("Approve and publish");
    expect(second.getByRole("checkbox", { name: CHECKED })).not.toBeChecked();
  });

  it("keeps Request review as the second button", async () => {
    api.capSubmitAlert.mockReturnValue(ok(own()));
    show(own(), ALL, AUTHOR);
    await take("Request review", "Send for review");
    expect(await screen.findByText("Review requested.")).toBeVisible();
    expect(api.capApproveAlert).not.toHaveBeenCalled();
    expect(api.capPublishAlert).not.toHaveBeenCalled();
  });

  it("puts a note on the first record only", async () => {
    acceptAll();
    show(own(), ALL, AUTHOR);
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: "Radar at 10:00" },
    });
    await take("Approve and publish", "Publish real warning");
    await screen.findByText("Published.");
    expect(api.capSubmitAlert.mock.calls[0]?.[0].body.note).toBe(
      "Radar at 10:00"
    );
    expect(api.capApproveAlert.mock.calls[0]?.[0].body.note).toBeNull();
    expect(api.capPublishAlert.mock.calls[0]?.[0].body.note).toBeNull();
  });

  it("goes on from Awaiting approval with the two calls that are left", async () => {
    acceptAll();
    show(own({ lifecycle_state: "SUBMITTED" }), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");
    await screen.findByText("Published.");
    expect(api.capSubmitAlert).not.toHaveBeenCalled();
    expect(api.capApproveAlert).toHaveBeenCalledOnce();
    expect(api.capPublishAlert).toHaveBeenCalledOnce();
  });
});

/** From now on the saved warning is this one, whatever the page shows. */
function savedIsNow(alert: CapAlertPublic) {
  api.capGetAlert.mockReset();
  api.capGetAlert.mockReturnValue(ok(alert));
}

describe("a warning changed after the page was opened", () => {
  const CALLS = [
    api.capSubmitAlert,
    api.capApproveAlert,
    api.capPublishAlert,
    api.capEmergencyPublishAlert,
  ];
  const nothingSent = () => {
    for (const call of CALLS) expect(call).not.toHaveBeenCalled();
  };

  it.each([
    ["DRAFT", "Approve and publish", "Publish practice warning"],
    ["DRAFT", "Request review", "Send for review"],
    ["SUBMITTED", "Approve and publish", "Publish practice warning"],
    ["SUBMITTED", "Approve only", "Approve now"],
    ["APPROVED", "Publish", "Publish practice warning"],
  ] as const)(
    "%s: %s stops before the first call, shows the new text and asks for a new tick",
    async (lifecycle_state, button, go) => {
      acceptAll();
      const drill = own({ lifecycle_state, status: "Exercise" });
      const now = {
        ...drill,
        status: "Actual" as const,
        updated_at: "2026-11-01T12:30:00Z",
      };
      const { rerender } = show(drill, ALL, AUTHOR);
      const first = await open(button);
      savedIsNow(now);
      // Publishing practice has no tick; the steps inside the service have one.
      for (const tick of first.queryAllByRole("checkbox"))
        fireEvent.click(tick);
      fireEvent.click(first.getByRole("button", { name: go }));

      expect(await screen.findByRole("alert")).toHaveTextContent(CHANGED_AFTER);
      nothingSent();
      expect(router.refresh).toHaveBeenCalled();

      rerender(<AlertActions alert={now} permissions={ALL} userId={AUTHOR} />);
      const again = await open(button);
      expect(again.getByText("Actual")).toBeVisible();
      expect(again.queryByText(PRACTICE)).toBeNull();
      expect(again.getByRole("checkbox", { name: CHECKED })).not.toBeChecked();
    }
  );

  it("Emergency publish stops too, and empties the reason", async () => {
    show(own({ status: "Exercise" }));
    fireEvent.click(screen.getByText("Emergency publish"));
    fireEvent.change(await screen.findByLabelText(REASON), {
      target: { value: "Storm surge now" },
    });
    savedIsNow(own({ status: "Actual" }));
    await confirm("Confirm emergency publish");
    expect(await screen.findByRole("alert")).toHaveTextContent(CHANGED_AFTER);
    nothingSent();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(screen.getByText("Emergency publish"));
    expect(await screen.findByLabelText(REASON)).toHaveValue("");
  });

  it.each([
    ["sender", { sender: "other@example.com" }],
    ["source", { source: "Another office" }],
    ["codes", { codes: ["profile:other"] }],
    ["incidents", { incidents: ["Storm 7"] }],
  ])("counts a changed %s as a change", async (_name, change) => {
    show(own({ lifecycle_state: "APPROVED" }));
    savedIsNow(own({ lifecycle_state: "APPROVED", ...change }));
    await take("Publish", "Publish real warning");
    expect(await screen.findByRole("alert")).toHaveTextContent(CHANGED_AFTER);
    nothingSent();
  });

  it("does nothing when the saved warning cannot be read", async () => {
    show(own({ lifecycle_state: "APPROVED" }));
    api.capGetAlert.mockReset();
    api.capGetAlert.mockReturnValue(noAnswer());
    await take("Publish", "Publish real warning");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The saved warning could not be read, so this step was not taken."
    );
    nothingSent();
  });

  it.each([
    ["clears a tick when the page gets another text", "version-2", false],
    ["keeps a tick when only the state was saved anew", "version-1", true],
  ])("%s under the dialog", async (_what, content_version, stays) => {
    const { rerender } = show(own(), ALL, AUTHOR);
    const dialog = await open("Approve and publish");
    fireEvent.click(dialog.getByRole("checkbox", { name: CHECKED }));
    rerender(
      <AlertActions
        alert={own({ content_version, updated_at: "2026-11-01T12:30:00Z" })}
        permissions={ALL}
        userId={AUTHOR}
      />
    );
    const tick = dialog.getByRole<HTMLInputElement>("checkbox", {
      name: CHECKED,
    });
    expect(tick.checked).toBe(stays);
  });
});

describe("the version that goes with a call", () => {
  const refusal = () => refused(409, "Changed.", "CAP_ALERT_CHANGED");
  const sent = (call: { mock: { calls: unknown[][] } }) => {
    const [options] = call.mock.calls[0] ?? [];
    return (
      options as
        | { body: { expected_content_version: string | null } }
        | undefined
    )?.body.expected_content_version;
  };

  it("is the one compared last, for each of the three steps", async () => {
    acceptAll();
    // The same words under a new number: the API was updated in between.
    api.capApproveAlert.mockReturnValue(
      ok(own({ content_version: "version-2", lifecycle_state: "APPROVED" }))
    );
    show(own(), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");
    expect(await screen.findByText("Published.")).toBeVisible();
    expect(sent(api.capSubmitAlert)).toBe("version-1");
    expect(sent(api.capApproveAlert)).toBe("version-1");
    expect(sent(api.capPublishAlert)).toBe("version-2");
  });

  it.each([
    ["DRAFT", "Request review", "Send for review", "capSubmitAlert"],
    ["SUBMITTED", "Approve only", "Approve now", "capApproveAlert"],
    ["APPROVED", "Publish", "Publish real warning", "capPublishAlert"],
  ] as const)(
    "%s: %s says what happened when the API finds an edit after the desk's read",
    async (lifecycle_state, button, go, call) => {
      api[call].mockReturnValue(refusal());
      show(own({ lifecycle_state }), ALL, AUTHOR);
      await take(button, go);
      expect(await screen.findByRole("alert")).toHaveTextContent(CHANGED_AFTER);
      expect(router.refresh).toHaveBeenCalled();
    }
  );

  it("stops an emergency publish of the older text, and lets the new text out", async () => {
    api.capEmergencyPublishAlert.mockReturnValueOnce(refusal());
    api.capEmergencyPublishAlert.mockReturnValue(ok(snapshot()));
    const { rerender } = show(own());
    const publish = async (reason: string) => {
      fireEvent.click(screen.getByText("Emergency publish"));
      const field = await screen.findByLabelText(REASON);
      expect(field).toHaveValue("");
      fireEvent.change(field, { target: { value: reason } });
      await confirm("Confirm emergency publish");
    };
    await publish("Storm surge now");
    expect(await screen.findByRole("alert")).toHaveTextContent(CHANGED_AFTER);
    expect(router.refresh).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    const now = own({
      content_version: "version-2",
      info: [deskInfo({ headline: "Changed by a colleague" })],
    });
    api.capGetAlert.mockReturnValue(ok(now));
    rerender(
      <AlertActions alert={now} permissions={ALL} userId="someone-else" />
    );
    await publish("The new text is right");
    expect(await screen.findByText(EMERGENCY_OUT)).toBeVisible();
    expect(
      api.capEmergencyPublishAlert.mock.calls.map(
        ([call]) => call.body.expected_content_version
      )
    ).toEqual(["version-1", "version-2"]);
  });
});

describe("a step that fails", () => {
  it("stops at a refused approval, and says which step and what state", async () => {
    acceptAll();
    api.capApproveAlert.mockReturnValue(
      refused(403, "no", "CAP_SELF_APPROVAL_NOT_ALLOWED")
    );
    api.capGetAlert.mockReturnValue(ok(own({ lifecycle_state: "SUBMITTED" })));
    show(own(), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Stopped at step 2 of 3: approve.");
    expect(alert).toHaveTextContent(
      "The warning is awaiting approval. It has not been published."
    );
    expect(alert).toHaveTextContent(
      "Ask a colleague who can approve warnings to approve it."
    );
    expect(api.capPublishAlert).not.toHaveBeenCalled();
    expect(screen.queryByText("Published.")).toBeNull();
    expect(router.refresh).toHaveBeenCalled();
  });

  it("stops at the first step without approving or publishing", async () => {
    acceptAll();
    api.capSubmitAlert.mockReturnValue(refused(409, "Wrong state"));
    show(own(), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Stopped at step 1 of 3: request review.");
    expect(alert).toHaveTextContent("The warning is still a draft.");
    expect(api.capApproveAlert).not.toHaveBeenCalled();
    expect(api.capPublishAlert).not.toHaveBeenCalled();
  });

  it("says it is published when only the answer to the last step was lost", async () => {
    acceptAll();
    api.capPublishAlert.mockReturnValue(noAnswer());
    api.capGetAlert.mockReturnValue(ok(own({ lifecycle_state: "PUBLISHED" })));
    show(own(), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "The warning is published. Do not publish it again."
    );
    // The state was read back, so nothing may call it unknown.
    expect(alert).not.toHaveTextContent("may or may not");
  });

  it("does not guess the state when it cannot be read", async () => {
    acceptAll();
    api.capPublishAlert.mockReturnValue(noAnswer());
    api.capGetAlert.mockReturnValue(noAnswer());
    show(own(), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Its state could not be read. Reload the page before you try again."
    );
  });

  it("never publishes text that changed after the page was opened", async () => {
    acceptAll();
    api.capSubmitAlert.mockReturnValue(
      ok(
        own({
          info: [deskInfo({ headline: "Changed by a colleague" })],
          lifecycle_state: "SUBMITTED",
        })
      )
    );
    api.capGetAlert.mockReturnValue(ok(own({ lifecycle_state: "SUBMITTED" })));
    show(own(), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This warning was changed after you opened it."
    );
    expect(api.capApproveAlert).not.toHaveBeenCalled();
    expect(api.capPublishAlert).not.toHaveBeenCalled();
  });

  it("is not stopped by empty fields or row ids the page read left out", async () => {
    acceptAll();
    api.capSubmitAlert.mockReturnValue(
      ok(
        own({
          info: [
            deskInfo({
              id: "another-row",
              onset: null,
            } as Partial<CapInfoPublic>),
          ],
          lifecycle_state: "SUBMITTED",
          restriction: null,
        })
      )
    );
    show(own(), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");
    expect(await screen.findByText("Published.")).toBeVisible();
  });
});

describe("someone who may not do every step", () => {
  it("sees Request review only without the approve right", async () => {
    show(own(), { ...ALL, approve: false }, AUTHOR);
    await screen.findByText("Validation passed.");
    expect(
      screen.getByRole("button", { name: "Request review" })
    ).toBeVisible();
    for (const name of ["Approve and publish", "Approve", "Publish"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("sees Request review only when the policy forbids self-approval", async () => {
    show(own({ self_approval_allowed: false }), ALL, AUTHOR);
    await screen.findByText("Validation passed.");
    expect(
      screen.getByRole("button", { name: "Request review" })
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Approve and publish" })
    ).toBeNull();
    expect(screen.getByText(COLLEAGUE_MUST)).toBeVisible();
  });

  it("treats an unknown policy as not allowed", () => {
    show(deskAlert(), ALL, AUTHOR);
    expect(
      screen.queryByRole("button", { name: "Approve and publish" })
    ).toBeNull();
  });

  it("counts an editor as an author", () => {
    show(
      deskAlert({ author_user_ids: [AUTHOR, "editor-id"] }),
      ALL,
      "editor-id"
    );
    expect(
      screen.queryByRole("button", { name: "Approve and publish" })
    ).toBeNull();
  });

  it("lets a colleague approve and publish while self-approval is off", async () => {
    show(deskAlert({ lifecycle_state: "SUBMITTED" }));
    const dialog = await open("Approve and publish");
    expect(dialog.queryByText(COLLEAGUE_LATER)).toBeNull();
  });

  it("says why Publish is off while the warning waits for approval", () => {
    show(
      deskAlert({ lifecycle_state: "SUBMITTED" }),
      { ...ALL, approve: false },
      AUTHOR
    );
    const publish = screen.getByRole("button", { name: "Publish" });
    expect(publish).toBeDisabled();
    expect(publish).toHaveAccessibleDescription(APPROVAL_FIRST);
  });

  it("gives an approver without the publish right one Approve step", async () => {
    api.capApproveAlert.mockReturnValue(ok(deskAlert()));
    show(deskAlert({ lifecycle_state: "SUBMITTED" }), {
      ...ALL,
      publish: false,
    });
    await take("Approve", "Approve now");
    expect(await screen.findByText("Approved.")).toBeVisible();
    expect(api.capPublishAlert).not.toHaveBeenCalled();
  });

  it("does not offer to publish a cancellation without the cancel right", () => {
    show(deskAlert({ lifecycle_state: "APPROVED", msg_type: "Cancel" }), {
      ...ALL,
      cancel: false,
    });
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
  });

  it("links to Edit draft, also for an approved alert, which reverts on save", () => {
    show(deskAlert({ lifecycle_state: "APPROVED" }));
    expect(screen.getByRole("link", { name: "Edit draft" })).toHaveAttribute(
      "href",
      `/desk/alerts/${deskAlert().id}/edit`
    );
    cleanup();
    show(deskAlert(), { ...ALL, edit: false });
    expect(screen.queryByRole("link", { name: "Edit draft" })).toBeNull();
  });
});

describe("the dialog", () => {
  it.each([
    ["Actual", "Public", LIVE, "Everyone"],
    [
      "Actual",
      "Restricted",
      "Not published to the public (Restricted)",
      "Weather service staff",
    ],
    [
      "Actual",
      "Private",
      "Not published to the public (Private)",
      "Weather service staff",
    ],
    ["Exercise", "Public", PRACTICE, "Nobody is told"],
    ["Exercise", "Restricted", PRACTICE, "no public page shows it"],
    ["Test", "Public", PRACTICE, "Nobody is told"],
    ["Draft", "Public", NOT_SHOWN, "no public page shows it"],
    ["System", "Public", NOT_SHOWN, "no public page shows it"],
  ] as const)(
    "says where %s and %s goes, and nothing else",
    async (status, scope, words, who) => {
      show(own({ scope, status }), ALL, AUTHOR);
      const dialog = await open("Approve and publish");
      expect(dialog.getByText(words)).toBeVisible();
      for (const other of [LIVE, PRACTICE, NOT_SHOWN]) {
        if (other !== words) expect(dialog.queryByText(other)).toBeNull();
      }
      expect(
        dialog.getByText("Who will get it").nextElementSibling
      ).toHaveTextContent(who);
    }
  );

  it("sums up status, level and colour, areas, expiry and who gets it", async () => {
    show(own(), ALL, AUTHOR);
    const dialog = await open("Approve and publish");
    const value = (term: string) =>
      dialog.getByText(term, { selector: "dt" }).nextElementSibling;
    expect(value("Status")).toHaveTextContent("Actual");
    expect(value("Level")).toHaveTextContent("Orange · Be prepared");
    expect(value("Areas")).toHaveTextContent("Saint Andrew");
    expect(value("Starts")).toHaveTextContent("1 Nov 2026, 08:00 AST");
    expect(dialog.queryByText("Expected from")).toBeNull();
    expect(value("Expires")).toHaveTextContent("2 Nov 2026, 08:00 AST");
    expect(value("Who will get it")).toHaveTextContent("public website");
    expect(dialog.getByText(COLLEAGUE_LATER)).toBeVisible();
    expect(dialog.getByText("Check affected areas.")).toBeVisible();
    expect(dialog.queryByText("Public note")).toBeNull();
  });

  it("says when the weather is expected, and that no start means at once", async () => {
    const info = deskInfo({ effective: null, onset: "2026-11-01T18:00:00Z" });
    show(own({ info: [info] }), ALL, AUTHOR);
    const dialog = await open("Approve and publish");
    const value = (term: string) =>
      dialog.getByText(term, { selector: "dt" }).nextElementSibling;
    expect(value("Starts")).toHaveTextContent("When it is published");
    expect(value("Expected from")).toHaveTextContent("1 Nov 2026, 14:00 AST");
  });

  it.each(["Approve and publish", "Emergency publish"])(
    "%s calls an All Clear an All Clear, not the colour below it",
    async (button) => {
      const clear = deskInfo({ response_types: ["AllClear"] });
      show(own({ info: [clear] }), ALL, AUTHOR);
      await waitFor(() =>
        expect(screen.getByText(button).closest("button")).toBeEnabled()
      );
      fireEvent.click(screen.getByText(button));
      const dialog = within(await screen.findByRole("alertdialog"));
      expect(
        dialog.getByText("Level", { selector: "dt" }).nextElementSibling
      ).toHaveTextContent(ONLY_ALL_CLEAR);
    }
  );

  it.each(["Approve and publish", "Emergency publish"])(
    "%s shows the note that goes out with the warning",
    async (button) => {
      show(own({ note: "Copied from an earlier warning" }), ALL, AUTHOR);
      await waitFor(() =>
        expect(screen.getByText(button).closest("button")).toBeEnabled()
      );
      fireEvent.click(screen.getByText(button));
      const dialog = within(await screen.findByRole("alertdialog"));
      expect(
        dialog.getByText("Public note").nextElementSibling
      ).toHaveTextContent("Copied from an earlier warning");
    }
  );

  it.each([
    ["Update", "Update: replaces"],
    ["Cancel", "Cancel: withdraws"],
  ] as const)("says what an %s is about", async (msg_type, words) => {
    show(
      own({
        msg_type,
        references: [
          {
            id: "r1",
            identifier: "urn:grenmet:cap:earlier",
            sender: "cap@example.com",
            sent: "2026-11-01T10:00:00Z",
            sequence: 0,
          },
        ],
      }),
      ALL,
      AUTHOR
    );
    const dialog = await open("Approve and publish");
    expect(dialog.getByText("Message").nextElementSibling).toHaveTextContent(
      `${words} the warning sent 1 Nov 2026, 06:00 AST (urn:grenmet:cap:earlier)`
    );
  });

  it.each([
    ["Approve and publish", "2099-11-01T12:00:00Z", "1 Nov 2099, 08:00 AST"],
    ["Emergency publish", "2099-11-01T12:00:00Z", "1 Nov 2099, 08:00 AST"],
    ["Approve and publish", null, "When it is published"],
    ["Emergency publish", null, "When it is published"],
  ])(
    "%s says when the warning starts (%s)",
    async (button, effective, words) => {
      show(own({ info: [deskInfo({ effective })] }), ALL, AUTHOR);
      await waitFor(() =>
        expect(screen.getByText(button).closest("button")).toBeEnabled()
      );
      fireEvent.click(screen.getByText(button));
      const dialog = within(await screen.findByRole("alertdialog"));
      expect(
        dialog.getByText("Starts", { selector: "dt" }).nextElementSibling
      ).toHaveTextContent(words);
    }
  );

  it("sums up every part of a warning with more than one", async () => {
    show(
      own({
        info: [
          deskInfo(),
          deskInfo({
            headline: "High Surf Advisory",
            id: "i2",
            severity: "Moderate",
          }),
        ],
      }),
      ALL,
      AUTHOR
    );
    const dialog = await open("Approve and publish");
    expect(dialog.getByText("Heavy Rainfall Warning")).toBeVisible();
    expect(dialog.getByText("High Surf Advisory")).toBeVisible();
    expect(dialog.getByText("Yellow · Be aware")).toBeVisible();
  });

  it("has a name and a description, takes the focus and gives it back", async () => {
    const user = userEvent.setup();
    show(own({ status: "Exercise" }), ALL, AUTHOR);
    const opener = screen.getByRole("button", { name: "Approve and publish" });
    await waitFor(() => expect(opener).toBeEnabled());
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("alertdialog", {
      name: "Approve and publish this warning?",
    });
    expect(dialog).toHaveAccessibleDescription(PRACTICE);
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Go back" })
      ).toHaveFocus()
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
    expect(api.capSubmitAlert).not.toHaveBeenCalled();
  });

  it("works with the keyboard alone and leaves the focus on the result", async () => {
    acceptAll();
    const user = userEvent.setup();
    show(own(), ALL, AUTHOR);
    const opener = screen.getByRole("button", { name: "Approve and publish" });
    await waitFor(() => expect(opener).toBeEnabled());
    opener.focus();
    await user.keyboard("{Enter}");
    const tick = await screen.findByRole("checkbox", { name: CHECKED });
    await waitFor(() => expect(tick).toHaveFocus());
    await user.keyboard(" ");
    const go = screen.getByRole("button", { name: "Publish real warning" });
    for (let i = 0; i < 3 && document.activeElement !== go; i += 1) {
      await user.tab();
    }
    expect(go).toHaveFocus();
    await user.keyboard("{Enter}");
    const result = await screen.findByText("Published.");
    await waitFor(() =>
      expect(document.activeElement).toContainElement(result)
    );
    expect(document.activeElement).toHaveAttribute("role", "status");
  });
});

describe("the last confirmation", () => {
  const withParts = {
    info: [
      deskInfo(),
      deskInfo({
        effective: null,
        expires: null,
        id: "i2",
        severity: "Moderate",
      }),
    ],
  };

  it.each([
    [
      "Alert",
      "Publish real warning",
      "This is real. The public gets: Orange · Be prepared, Saint Andrew, from 1 Nov 2026, 08:00 AST until 2 Nov 2026, 08:00 AST; Yellow · Be aware, Saint Andrew, from now until further notice.",
    ],
    [
      "Update",
      "Publish real update",
      "This is real. It replaces an earlier warning. The public gets: Orange · Be prepared, Saint Andrew, from 1 Nov 2026, 08:00 AST until 2 Nov 2026, 08:00 AST; Yellow · Be aware, Saint Andrew, from now until further notice.",
    ],
    [
      "Cancel",
      "Publish real cancellation",
      "This is real. It withdraws an earlier warning. The public is told.",
    ],
  ] as const)(
    "of a real %s names the facts in the tick and the real thing on the button",
    async (msg_type, button, facts) => {
      show(own({ ...withParts, msg_type }), ALL, AUTHOR);
      const dialog = await open("Approve and publish");
      const go = dialog.getByRole("button", { name: button });
      expect(go).toBeDisabled();
      fireEvent.click(dialog.getByRole("checkbox", { name: facts }));
      expect(go).toBeEnabled();
    }
  );

  it("of a real All Clear never names the colour below it", async () => {
    show(
      own({ info: [deskInfo({ response_types: ["AllClear"] })] }),
      ALL,
      AUTHOR
    );
    const dialog = await open("Approve and publish");
    expect(
      dialog.getByRole("checkbox", { name: GETS_ALL_CLEAR })
    ).not.toBeChecked();
  });

  it.each([
    ["Exercise", "Alert", "Publish practice warning"],
    ["Test", "Update", "Publish practice update"],
    ["Exercise", "Cancel", "Publish practice cancellation"],
  ] as const)(
    "of a practice %s %s is one button without a tick",
    async (status, msg_type, button) => {
      acceptAll();
      const practice = own({ msg_type, status });
      show(practice, ALL, AUTHOR);
      const dialog = await open("Approve and publish");
      expect(dialog.queryByRole("checkbox")).toBeNull();
      expect(api.capSubmitAlert).not.toHaveBeenCalled();
      expect(dialog.getByRole("button", { name: button })).toBeEnabled();
    }
  );

  it.each([
    { scope: "Restricted" },
    { scope: "Private" },
    { status: "Draft" },
    { status: "System" },
  ] as const)("never calls %o real or practice", async (kind) => {
    show(own(kind), ALL, AUTHOR);
    const dialog = await open("Approve and publish");
    expect(
      dialog.getByRole("checkbox", { name: "I have checked this warning" })
    ).not.toBeChecked();
    expect(
      dialog.getByRole("button", { name: "Approve and publish now" })
    ).toBeDisabled();
  });

  it("of an imported practice warning still asks to compare it with its source", async () => {
    show(
      own({
        import_source: "feed",
        lifecycle_state: "APPROVED",
        status: "Exercise",
      })
    );
    const dialog = await open("Publish");
    const go = dialog.getByRole("button", { name: "Publish practice warning" });
    expect(go).toBeDisabled();
    expect(go).toHaveAccessibleDescription("Tick the box first");
    fireEvent.click(dialog.getByRole("checkbox", { name: IMPORT_TICK }));
    expect(go).toBeEnabled();
  });
});

describe("who acts next", () => {
  const next = () => screen.queryByText(NEXT)?.textContent ?? null;
  const NO_APPROVE = { ...ALL, approve: false };
  const NO_SUBMIT = { ...NO_APPROVE, submit: false };

  it.each([
    [
      "Actual",
      "DRAFT",
      NO_APPROVE,
      "Next: request review. Then a colleague who can approve opens this warning. Approvers on duty are asked; if none, all approvers. If nobody answers, tell a colleague yourself.",
    ],
    [
      "Actual",
      "SUBMITTED",
      NO_APPROVE,
      "Next: a colleague who can approve opens this warning. Approvers on duty are asked; if none, all approvers. If nobody answers, tell a colleague yourself.",
    ],
    [
      "Exercise",
      "DRAFT",
      NO_APPROVE,
      "Next: request review, then tell a colleague yourself. The desk sends no message for practice.",
    ],
    [
      "Draft",
      "SUBMITTED",
      NO_APPROVE,
      "Next: tell a colleague yourself. The desk sends no message for status Draft.",
    ],
    [
      "Actual",
      "DRAFT",
      NO_SUBMIT,
      "Next: a colleague who can request review sends this warning for approval.",
    ],
    ["Actual", "DRAFT", ALL, null],
    ["Actual", "APPROVED", NO_APPROVE, null],
  ] as const)(
    "%s in state %s",
    (status, lifecycle_state, permissions, words) => {
      show(deskAlert({ lifecycle_state, status }), permissions);
      expect(next()).toBe(words);
    }
  );

  it("is a colleague for an author who may approve others' warnings only", () => {
    show(own({ self_approval_allowed: false }), ALL, AUTHOR);
    expect(next()).toContain("Next: request review.");
  });

  it.each([
    [
      "DRAFT",
      NO_SUBMIT,
      "someone-else",
      "Needs approval first. Ask a colleague who can request review to send it.",
    ],
    [
      "SUBMITTED",
      NO_APPROVE,
      "someone-else",
      "Needs approval first. A colleague who can approve opens this warning.",
    ],
    [
      "SUBMITTED",
      ALL,
      AUTHOR,
      "Needs approval first. You wrote or edited this warning, so a colleague must approve it.",
    ],
  ] as const)(
    "a grey Publish in state %s says what to do",
    (lifecycle_state, permissions, userId, words) => {
      show(deskAlert({ lifecycle_state }), permissions, userId);
      const publish = screen.getByRole("button", { name: "Publish" });
      expect(publish).toBeDisabled();
      expect(publish).toHaveAccessibleDescription(words);
    }
  );
});

describe("the words beside Emergency publish", () => {
  const NORMALLY = "You can publish normally above.";
  const NOT_NEEDED = "Not needed for practice.";
  const CAN_WAIT = "Practice can wait for a colleague.";
  const beside = () =>
    screen.getByText("Emergency").closest("details") as HTMLElement;
  const emergency = () =>
    screen.getByText("Emergency publish").closest("button");

  it.each([
    ["Actual", ALL, NORMALLY],
    ["Exercise", ALL, `${NOT_NEEDED} ${NORMALLY}`],
    ["Exercise", { ...ALL, approve: false }, `${NOT_NEEDED} ${CAN_WAIT}`],
  ] as const)(
    "for %s say what else this person can do",
    async (status, permissions, words) => {
      show(own({ status }), permissions, AUTHOR);
      await screen.findByText("Validation passed.");
      expect(within(beside()).getByText(words)).toBeInTheDocument();
      expect(emergency()).toBeEnabled();
    }
  );

  it("promise no normal way when this person has none", async () => {
    show(own(), { ...ALL, approve: false }, AUTHOR);
    await screen.findByText("Validation passed.");
    for (const words of [NORMALLY, NOT_NEEDED, CAN_WAIT]) {
      expect(beside()).not.toHaveTextContent(words);
    }
    expect(emergency()).toBeEnabled();
  });

  it("promise no normal way before the check has passed", async () => {
    api.capValidateAlert.mockReturnValue(
      ok({ errors: ["Expires is missing"], is_valid: false, warnings: [] })
    );
    show(own(), ALL, AUTHOR);
    expect(beside()).not.toHaveTextContent(NORMALLY);
    await screen.findByText("Error: Expires is missing");
    expect(beside()).not.toHaveTextContent(NORMALLY);
    expect(emergency()).toBeEnabled();
  });
});

describe("approval and publishing by a colleague", () => {
  it("offers colleague review only with cap.alert.review, not approve alone", () => {
    const submitted = deskAlert({ lifecycle_state: "SUBMITTED" });
    show(submitted, { ...ALL, review: false });
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
    cleanup();
    show(submitted, { ...ALL, approve: false });
    expect(
      screen.getByRole("button", { name: "Mark reviewed" })
    ).toBeInTheDocument();
  });

  it("hides colleague review buttons from the author", () => {
    show(deskAlert({ lifecycle_state: "SUBMITTED" }), ALL, AUTHOR);
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
  });

  it("asks for a note before Request changes, and says so", async () => {
    api.capRecordAlertReview.mockReturnValue(ok(deskAlert()));
    show(deskAlert({ lifecycle_state: "SUBMITTED" }));
    const changes = screen.getByRole("button", { name: "Request changes" });
    expect(changes).toBeDisabled();
    expect(changes).toHaveAccessibleDescription("Write a note first");
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: "Wrong parish" },
    });
    fireEvent.click(changes);
    await waitFor(() =>
      expect(api.capRecordAlertReview).toHaveBeenCalledWith({
        body: { note: "Wrong parish", outcome: "changes_requested" },
        path: { alert_id: deskAlert().id },
      })
    );
  });

  it("publishes an approved alert only after the dialog", async () => {
    api.capPublishAlert.mockReturnValue(ok(snapshot()));
    show(deskAlert({ lifecycle_state: "APPROVED" }));
    const dialog = await open("Publish");
    expect(api.capPublishAlert).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("checkbox", { name: CHECKED }));
    fireEvent.click(
      dialog.getByRole("button", { name: "Publish real warning" })
    );
    await screen.findByText("Published.");
    expect(api.capPublishAlert).toHaveBeenCalledWith({
      body: {
        confirm_imported: false,
        expected_content_version: "version-1",
        note: null,
      },
      path: { alert_id: deskAlert().id },
    });
  });

  it("shows each CAP 1.2 schema problem when a publish is refused with 422", async () => {
    api.capPublishAlert.mockReturnValue(
      refused(
        422,
        "CAP XML does not conform to the official CAP 1.2 schema: line 4: sent is not a date; line 12: area missing"
      )
    );
    show(deskAlert({ lifecycle_state: "APPROVED" }));
    await take("Publish", "Publish real warning");
    expect(await screen.findByRole("alert")).toHaveTextContent(SCHEMA_REFUSED);
    expect(screen.getByText("line 4: sent is not a date")).toBeVisible();
    expect(screen.getByText("line 12: area missing")).toBeVisible();
  });

  it("shows the session notice with a sign-in link on 401", async () => {
    api.capPublishAlert.mockReturnValue(refused(401, "expired"));
    show(deskAlert({ lifecycle_state: "APPROVED" }));
    await take("Publish", "Publish real warning");
    expect(
      await screen.findByRole("link", {
        name: "Sign in again (opens a new tab)",
      })
    ).toHaveAttribute("href", "/desk/signin");
  });
});

describe("emergency publish", () => {
  it("sits in its own closed section, away from the normal buttons", () => {
    show(own(), ALL, AUTHOR);
    const section = screen.getByText("Emergency").closest("details");
    expect(section).not.toHaveAttribute("open");
    expect(section).toContainElement(
      screen.getByText("Emergency publish").closest("button")
    );
    expect(section).not.toContainElement(
      screen.getByRole("button", { name: "Approve and publish" })
    );
  });

  it.each([
    ["an Update that leaves a time without a warning", [GAP_FROM_API], 1],
    ["any other answer of the check", ["Check affected areas."], 0],
  ])("tells the forecaster about %s", async (_what, warnings, times) => {
    api.capValidateAlert.mockReturnValue(
      ok({ errors: [], is_valid: true, warnings })
    );
    show(deskAlert());
    await screen.findByText("Validation passed.");
    fireEvent.click(screen.getByText("Emergency"));
    fireEvent.click(screen.getByText("Emergency publish"));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.queryAllByText(NEITHER)).toHaveLength(times);
    if (times > 0) expect(dialog.getByText(GAP)).toBeVisible();
    expect(dialog.queryByText(NO_ANSWER_YET)).toBeNull();
    expect(dialog.queryByText(NO_CHECK)).toBeNull();
    fireEvent.change(dialog.getByLabelText(REASON), {
      target: { value: "Storm already over the island" },
    });
    expect(
      dialog.getByRole("button", { name: "Confirm emergency publish" })
    ).toBeEnabled();
  });

  it("says that the check has not answered yet, does not wait for it, and shows a late answer", async () => {
    let answer: (result: unknown) => void = () => undefined;
    api.capValidateAlert.mockReturnValue({
      unwrap: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText(NO_ANSWER_YET)).toBeVisible();
    fireEvent.change(dialog.getByLabelText(REASON), {
      target: { value: "Storm already over the island" },
    });
    const go = dialog.getByRole("button", {
      name: "Confirm emergency publish",
    });
    expect(go).toBeEnabled();
    await act(async () =>
      answer({ errors: [], is_valid: true, warnings: [GAP_FROM_API] })
    );
    expect(dialog.getByText(GAP)).toBeVisible();
    expect(dialog.queryByText(NO_ANSWER_YET)).toBeNull();
    expect(go).toBeEnabled();
  });

  it("says that the check could not run, and still lets the warning out", async () => {
    api.capValidateAlert.mockReturnValue(noAnswer());
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(await dialog.findByText(NO_CHECK)).toBeVisible();
    fireEvent.change(dialog.getByLabelText(REASON), {
      target: { value: "Storm already over the island" },
    });
    expect(
      dialog.getByRole("button", { name: "Confirm emergency publish" })
    ).toBeEnabled();
  });

  it.each([
    ["the warning service checks too", "version-1", MAY_SKIP],
    ["nobody else checks when the warning has no version", null, NOBODY],
  ])(
    "says before the confirmation that %s",
    async (_who, content_version, words) => {
      show(deskAlert({ content_version }));
      fireEvent.click(screen.getByText("Emergency publish"));
      const dialog = within(await screen.findByRole("alertdialog"));
      expect(dialog.getByText(words)).toBeVisible();
      fireEvent.change(dialog.getByLabelText(REASON), {
        target: { value: "Storm already over the island" },
      });
      expect(
        dialog.getByRole("button", { name: "Confirm emergency publish" })
      ).toBeEnabled();
    }
  );

  it("is two clicks away even when the check does not answer", async () => {
    api.capValidateAlert.mockReturnValue(noAnswer());
    api.capEmergencyPublishAlert.mockReturnValue(
      ok(snapshot("line 2: element 'sent': not a valid date"))
    );
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency"));
    fireEvent.click(screen.getByText("Emergency publish"));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText(LIVE)).toBeVisible();
    expect(dialog.queryByRole("checkbox")).toBeNull();
    const reason = dialog.getByLabelText(REASON);
    await waitFor(() => expect(reason).toHaveFocus());
    const go = dialog.getByRole("button", {
      name: "Confirm emergency publish",
    });
    expect(go).toBeDisabled();
    expect(go).toHaveAccessibleDescription("Write the reason first");
    fireEvent.change(reason, {
      target: { value: "Storm already over the island" },
    });
    fireEvent.click(go);

    expect(
      await screen.findByText("Published with a CAP format problem")
    ).toBeVisible();
    expect(screen.getByText(NOT_A_DATE)).toBeVisible();
    expect(api.capEmergencyPublishAlert).toHaveBeenCalledWith({
      body: {
        confirm_imported: false,
        expected_content_version: "version-1",
        reason: "Storm already over the island",
      },
      path: { alert_id: deskAlert().id },
    });
  });

  it.each([
    ["fails", () => noAnswer()],
    ["never answers", () => ({ unwrap: () => new Promise(() => undefined) })],
  ])(
    "goes out with a warning when the read before it %s and the page has no version",
    async (_how, read) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        api.capEmergencyPublishAlert.mockReturnValue(ok(snapshot()));
        show(deskAlert({ content_version: null }));
        api.capGetAlert.mockReset();
        api.capGetAlert.mockReturnValue(read());
        fireEvent.click(screen.getByText("Emergency publish"));
        fireEvent.change(await screen.findByLabelText(REASON), {
          target: { value: "Storm surge now" },
        });
        await confirm("Confirm emergency publish");
        // The page waits 3 seconds for the read, then publishes without it.
        await vi.advanceTimersByTimeAsync(3000);
        expect(await screen.findByText(COULD_NOT_CHECK)).toBeVisible();
        expect(api.capEmergencyPublishAlert).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("waits exactly 3 seconds for the read, and a late answer changes nothing", async () => {
    api.capEmergencyPublishAlert.mockReturnValue(ok(snapshot()));
    show(own({ status: "Exercise" }));
    let answer: (alert: CapAlertPublic) => void = () => undefined;
    api.capGetAlert.mockReset();
    api.capGetAlert.mockReturnValue({
      unwrap: () =>
        new Promise<CapAlertPublic>((resolve) => {
          answer = resolve;
        }),
    });
    fireEvent.click(screen.getByText("Emergency publish"));
    fireEvent.change(await screen.findByLabelText(REASON), {
      target: { value: "Storm surge now" },
    });
    const go = screen.getByRole("button", {
      name: "Confirm emergency publish",
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(go);
      await act(() => vi.advanceTimersByTimeAsync(2900));
      expect(api.capEmergencyPublishAlert).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(api.capEmergencyPublishAlert).toHaveBeenCalledTimes(1);
      answer(own({ status: "Actual" }));
      await act(() => vi.advanceTimersByTimeAsync(1000));
    } finally {
      vi.useRealTimers();
    }
    // The API compared the page's version, so there is nothing left to warn of.
    expect(await screen.findByText(EMERGENCY_OUT)).toBeVisible();
    expect(screen.queryByText(COULD_NOT_CHECK)).toBeNull();
    expect(screen.queryByText(CHANGED_AFTER)).toBeNull();
    expect(api.capEmergencyPublishAlert).toHaveBeenCalledTimes(1);
    expect(
      api.capEmergencyPublishAlert.mock.calls[0]?.[0].body
        .expected_content_version
    ).toBe("version-1");
  });

  it("says before the button what happens after a change, and who checks when the desk cannot", async () => {
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText(CHANGED_STOPS)).toBeVisible();
    expect(dialog.getByText(MAY_SKIP)).toBeVisible();
  });

  it("says of a drill that nobody outside the service is notified", async () => {
    show(deskAlert({ status: "Exercise" }));
    fireEvent.click(screen.getByText("Emergency publish"));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(
      dialog.getByText("Practice: nobody outside the service is notified")
    ).toBeVisible();
    expect(
      dialog.getByText("Who will get it").nextElementSibling
    ).toHaveTextContent("Nobody outside the service is told");
  });

  it("empties the reason when the dialog is closed", async () => {
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    fireEvent.change(await screen.findByLabelText(REASON), {
      target: { value: "Storm surge now" },
    });
    await confirm("Go back");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(screen.getByText("Emergency publish"));
    expect(await screen.findByLabelText(REASON)).toHaveValue("");
  });

  it("says before the button that a typed note is not recorded", async () => {
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    let dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.queryByText("Your note")).toBeNull();
    await confirm("Go back");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: "Ask the radar team" },
    });
    fireEvent.click(screen.getByText("Emergency publish"));
    dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText("Ask the radar team")).toBeVisible();
    expect(dialog.getByText(NOTE_NOT_RECORDED)).toBeVisible();
    // The reason stays the forecaster's own words.
    expect(dialog.getByLabelText(REASON)).toHaveValue("");
  });

  it("keeps the written reason when the call fails", async () => {
    api.capEmergencyPublishAlert.mockReturnValue(noAnswer());
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    fireEvent.change(await screen.findByLabelText(REASON), {
      target: { value: "Storm surge now" },
    });
    await confirm("Confirm emergency publish");
    await screen.findByRole("alert");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(screen.getByText("Emergency publish"));
    expect(await screen.findByLabelText(REASON)).toHaveValue("Storm surge now");
  });

  it("is not offered without the duty-supervisor permission", () => {
    show(deskAlert(), { ...ALL, emergencyPublish: false });
    expect(screen.queryByText("Emergency")).toBeNull();
    expect(screen.queryByText("Emergency publish")).toBeNull();
  });
});

describe("an imported partner alert", () => {
  const imported = deskAlert({
    import_source: "feed",
    lifecycle_state: "APPROVED",
    schema_conformant: false,
    schema_error: "severity Critical is not a CAP value",
  });

  it("is flagged and cannot be published until the forecaster confirms it", async () => {
    api.capPublishAlert.mockReturnValue(ok(snapshot()));
    show(imported);
    expect(
      screen.getByText("Imported from another sender (feed)")
    ).toBeVisible();
    expect(screen.getByText(NOT_A_CAP_VALUE)).toBeVisible();
    const dialog = await open("Publish");
    fireEvent.click(dialog.getByRole("checkbox", { name: CHECKED }));
    const go = dialog.getByRole("button", { name: "Publish real warning" });
    expect(go).toBeDisabled();

    fireEvent.click(dialog.getByRole("checkbox", { name: IMPORT_TICK }));
    fireEvent.click(go);
    await waitFor(() =>
      expect(api.capPublishAlert).toHaveBeenCalledWith({
        body: {
          confirm_imported: true,
          expected_content_version: "version-1",
          note: null,
        },
        path: { alert_id: imported.id },
      })
    );
  });

  it("explains a 409 asking for the confirmation", async () => {
    api.capPublishAlert.mockReturnValue(
      refused(409, "This alert was imported. ... confirm_imported set to true.")
    );
    show(imported);
    const dialog = await open("Publish");
    fireEvent.click(dialog.getByRole("checkbox", { name: CHECKED }));
    fireEvent.click(dialog.getByRole("checkbox", { name: IMPORT_TICK }));
    fireEvent.click(
      dialog.getByRole("button", { name: "Publish real warning" })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(IMPORTED_NOTICE);
  });

  it("cannot be updated from the desk once published", () => {
    show({ ...imported, lifecycle_state: "PUBLISHED" });
    expect(screen.queryByRole("button", { name: "Issue update" })).toBeNull();
  });
});

describe("a published alert", () => {
  const published = deskAlert({ lifecycle_state: "PUBLISHED" });

  it("issues an Update and opens it for editing", async () => {
    api.capIssueAlertUpdate.mockReturnValue(
      ok(deskAlert({ id: "99999999-2222-4333-8444-555555555555" }))
    );
    show(published);
    fireEvent.click(screen.getByRole("button", { name: "Issue update" }));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        "/desk/alerts/99999999-2222-4333-8444-555555555555/edit"
      )
    );
    expect(api.capIssueAlertUpdate).toHaveBeenCalledWith({
      path: { alert_id: published.id },
    });
  });

  it("shows why an Update was refused", async () => {
    api.capIssueAlertUpdate.mockReturnValue(
      refused(409, "Only a published warning can be updated.")
    );
    show(published);
    fireEvent.click(screen.getByRole("button", { name: "Issue update" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Only a published warning can be updated."
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("cancels with a reason after the confirmation", async () => {
    api.capCancelAlert.mockReturnValue(ok(published));
    show(published);
    const cancel = screen.getByRole("button", { name: "Cancel alert" });
    expect(cancel).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Cancellation reason"), {
      target: { value: "Issued in error" },
    });
    fireEvent.click(cancel);
    await confirm("Confirm cancellation");
    await screen.findByText(PATTERN_7);
    expect(api.capCancelAlert).toHaveBeenCalledWith({
      body: { note: "Issued in error" },
      path: { alert_id: published.id },
    });
  });

  it("shows the reason that goes out before the cancellation is confirmed", async () => {
    show(published);
    fireEvent.change(screen.getByLabelText("Cancellation reason"), {
      target: { value: "Issued in error\nNo rain fell" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel alert" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    expect(dialog.getByText("Public reason")).toBeVisible();
    expect(dialog.getByText(REASON_AS_TYPED)).toHaveClass(
      "whitespace-pre-line"
    );
  });

  it("never fills the public reason with the note for the audit history", async () => {
    api.capSubmitAlert.mockReturnValue(refused(409, "Wrong state"));
    const { rerender } = show(own(), ALL, AUTHOR);
    fireEvent.change(screen.getByLabelText(NOTE), {
      target: { value: "Ask the radar team" },
    });
    await take("Approve and publish", "Publish real warning");
    await screen.findByRole("alert");
    // A colleague had published it meanwhile, and the page gets that state.
    rerender(
      <AlertActions
        alert={own({ lifecycle_state: "PUBLISHED" })}
        permissions={ALL}
        userId={AUTHOR}
      />
    );
    expect(screen.getByLabelText("Cancellation reason")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Cancel alert" })).toBeDisabled();
  });

  it.each([{ status: "Exercise" }, { scope: "Private" }] as const)(
    "says that the cancellation stays inside: %o",
    async (kind) => {
      api.capCancelAlert.mockReturnValue(ok(published));
      show({ ...published, ...kind });
      expect(screen.queryByText(PUBLIC_CANCEL)).toBeNull();
      fireEvent.change(screen.getByLabelText("Cancellation reason"), {
        target: { value: "Issued in error" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Cancel alert" }));
      const dialog = within(await screen.findByRole("alertdialog"));
      expect(dialog.getByText("Reason")).toBeVisible();
      expect(dialog.queryByText(PUBLIC_CANCEL)).toBeNull();
      await confirm("Confirm cancellation");
      await screen.findByText(
        "Cancelled. A CAP Cancel message was issued for this alert. It does not go to the public."
      );
    }
  );

  it("does not record a cancellation reason that was given up", async () => {
    api.capExpireAlert.mockReturnValue(ok(published));
    show(published);
    fireEvent.change(screen.getByLabelText("Cancellation reason"), {
      target: { value: "Issued in error" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mark expired" }));
    await confirm("Confirm: mark expired");
    await screen.findByText("Marked expired. No public message was sent.");
    expect(api.capExpireAlert).toHaveBeenCalledWith(
      expect.objectContaining({ body: { note: null } })
    );
  });

  it("marks it expired without a public message", async () => {
    api.capExpireAlert.mockReturnValue(ok(published));
    show(published);
    fireEvent.click(screen.getByRole("button", { name: "Mark expired" }));
    await confirm("Confirm: mark expired");
    await screen.findByText("Marked expired. No public message was sent.");
  });

  it("shows a refused cancellation", async () => {
    api.capCancelAlert.mockReturnValue(refused(403, "Missing permission"));
    show(published);
    fireEvent.change(screen.getByLabelText("Cancellation reason"), {
      target: { value: "Issued in error" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel alert" }));
    await confirm("Confirm cancellation");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You do not have permission for this action."
    );
  });
});

describe("Cancel and Mark expired follow their own keys", () => {
  const noWithdraw: DeskPermissions = {
    ...ALL,
    cancel: false,
    escalate: false,
    expire: false,
    feedDelete: false,
    publish: false,
  };
  const both = deskAlert({
    allowed_actions: ["cancel", "expire"],
    lifecycle_state: "PUBLISHED",
  });

  it("a cancel-only role can cancel but not mark expired", () => {
    show(both, { ...noWithdraw, cancel: true });
    expect(screen.getByRole("button", { name: "Cancel alert" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Mark expired" })).toBeNull();
  });

  it("an expire-only role can mark expired but not cancel", () => {
    show(both, { ...noWithdraw, expire: true });
    expect(screen.getByRole("button", { name: "Mark expired" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Cancel alert" })).toBeNull();
  });

  it("a publish-only role gets neither button", () => {
    show(both, { ...noWithdraw, publish: true });
    expect(screen.queryByRole("button", { name: "Cancel alert" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark expired" })).toBeNull();
  });
});

describe("buttons follow the API's allowed_actions", () => {
  it("hides Cancel when the API does not list cancel, and keeps Mark expired", () => {
    show(
      deskAlert({ allowed_actions: ["expire"], lifecycle_state: "PUBLISHED" })
    );
    expect(screen.queryByRole("button", { name: "Cancel alert" })).toBeNull();
    expect(screen.getByRole("button", { name: "Mark expired" })).toBeVisible();
  });

  it("keeps Publish disabled when the API does not list publish, even when approved", async () => {
    show(
      deskAlert({
        allowed_actions: ["emergency_publish"],
        lifecycle_state: "APPROVED",
      })
    );
    await screen.findByText("Validation passed.");
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
  });

  it("offers the draft steps only when the API lists submit", () => {
    show(deskAlert({ allowed_actions: ["emergency_publish"] }));
    expect(screen.queryByRole("button", { name: "Request review" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Approve and publish" })
    ).toBeNull();
  });
});

describe("a self-approved warning awaiting review", () => {
  const pending = () =>
    deskAlert({
      lifecycle_state: "PUBLISHED",
      review_pending: true,
      self_approved: true,
    });

  it("shows the badge text and lets a colleague mark it reviewed, once published", async () => {
    api.capRecordAlertReview.mockReturnValue(ok(deskAlert()));
    show(pending(), ALL, "colleague-id");
    expect(screen.getByText("Self-approved — review pending")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Mark reviewed" }));
    await waitFor(() =>
      expect(api.capRecordAlertReview).toHaveBeenCalledWith({
        body: { note: null, outcome: "reviewed" },
        path: { alert_id: pending().id },
      })
    );
  });

  it("offers Mark reviewed once, also while still approved", () => {
    show(
      deskAlert({
        lifecycle_state: "APPROVED",
        review_pending: true,
        self_approved: true,
      }),
      ALL,
      "colleague-id"
    );
    expect(
      screen.getAllByRole("button", { name: "Mark reviewed" })
    ).toHaveLength(1);
  });

  it("does not offer the button to the author or without cap.alert.review", () => {
    show(pending(), ALL, "author-id");
    expect(screen.getByText("Self-approved — review pending")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
    cleanup();
    show(pending(), { ...ALL, review: false }, "colleague-id");
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
  });

  it("hides Mark reviewed from someone who edited it, not only from its creator", () => {
    show(
      deskAlert({
        author_user_ids: ["author-id", "editor-id"],
        lifecycle_state: "PUBLISHED",
        review_pending: true,
        self_approved: true,
      }),
      ALL,
      "editor-id"
    );
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
  });

  it("says it was reviewed once a colleague has", () => {
    show(
      deskAlert({
        lifecycle_state: "PUBLISHED",
        review_pending: false,
        reviewed_at: "2026-11-01T13:00:00Z",
        self_approved: true,
      }),
      ALL,
      "colleague-id"
    );
    expect(screen.getByText(SELF_APPROVED_REVIEWED)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull();
  });
});

const OPEN_AGAIN = /The desk is open again\. The last step was not done/u;
const TRY_HERE = /try again here/u;
const AUDIT_NOTE = "Note for the audit history (optional)";
describe("the desk was locked as a step was sent", () => {
  const unlock = () =>
    act(() => {
      window.dispatchEvent(new Event(SIGN_IN_OPEN_EVENT));
    });
  const LOCKED =
    "The desk was locked, so this was not done. Unlock it, then retry.";
  const saysSo = () => screen.findByText(LOCKED);

  it("keeps the page and the note, and reads it again once unlocked", async () => {
    api.capApproveAlert.mockReturnValue(
      refused(401, "locked", "session_locked")
    );
    show(own({ lifecycle_state: "SUBMITTED" }), ALL, AUTHOR);
    fireEvent.change(screen.getByLabelText(AUDIT_NOTE), {
      target: { value: "Checked with the radar" },
    });
    await take("Approve and publish", "Publish real warning");

    expect(await saysSo()).toBeVisible();
    expect(router.refresh).not.toHaveBeenCalled();
    unlock();
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(screen.queryByText(LOCKED)).toBeNull();
    expect(screen.getByText(OPEN_AGAIN)).toBeVisible();
    expect(screen.getByLabelText(AUDIT_NOTE)).toHaveValue(
      "Checked with the radar"
    );
  });

  it("keeps the reason of an emergency publish", async () => {
    api.capEmergencyPublishAlert.mockReturnValue(
      refused(401, "locked", "session_locked")
    );
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    fireEvent.change(screen.getByLabelText(REASON), {
      target: { value: "Flash flood under way" },
    });
    await confirm("Confirm emergency publish");

    expect(await saysSo()).toBeVisible();
    expect(router.refresh).not.toHaveBeenCalled();
    unlock();
    expect(screen.queryByText(LOCKED)).toBeNull();
    expect(screen.getByText(OPEN_AGAIN)).toBeVisible();
    fireEvent.click(screen.getByText("Emergency publish"));
    expect(screen.getByLabelText(REASON)).toHaveValue("Flash flood under way");
  });

  it("hears an unlock from the moment it says that the desk was locked", async () => {
    api.capEmergencyPublishAlert.mockReturnValue(
      refused(401, "locked", "session_locked")
    );
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    fireEvent.change(screen.getByLabelText(REASON), {
      target: { value: "Flash flood under way" },
    });
    const seen = new MutationObserver(() => {
      if (!screen.queryByText(LOCKED)) return;
      seen.disconnect();
      window.dispatchEvent(new Event(SIGN_IN_OPEN_EVENT));
    });
    seen.observe(document.body, { childList: true, subtree: true });
    await confirm("Confirm emergency publish");

    expect(await screen.findByText(OPEN_AGAIN)).toBeVisible();
    expect(screen.queryByText(LOCKED)).toBeNull();
  });

  it("asks for the reason again when the warning has another text by then", async () => {
    api.capEmergencyPublishAlert.mockReturnValue(
      refused(401, "locked", "session_locked")
    );
    const { rerender } = show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    fireEvent.change(screen.getByLabelText(REASON), {
      target: { value: "Flash flood under way" },
    });
    await confirm("Confirm emergency publish");
    await saysSo();
    unlock();
    rerender(
      <AlertActions
        alert={deskAlert({ content_version: "version-2" })}
        permissions={ALL}
        userId="someone-else"
      />
    );
    fireEvent.click(screen.getByText("Emergency publish"));
    expect(screen.getByLabelText(REASON)).toHaveValue("");
  });
});

const STANDS = /The warning is awaiting approval/u;

describe("another person signed in after the page was opened", () => {
  const SIGNED_IN_NOW = "Not done: Ben Next is signed in now.";

  function accountChanged() {
    const error = Object.assign(new Error("failed"), {
      data: { code: "account_changed", signed_in: "Ben Next" },
      name: "ResponseError",
      status: 412,
    });
    return { unwrap: () => Promise.reject(error) };
  }

  it("names them, stops the steps and keeps this page", async () => {
    acceptAll();
    api.capApproveAlert.mockReturnValue(accountChanged());
    show(own({ lifecycle_state: "SUBMITTED" }), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");

    expect(await screen.findByText(SIGNED_IN_NOW)).toBeVisible();
    expect(api.capPublishAlert).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Approve and publish" })
    ).toBeEnabled();
  });

  it("keeps the note when the read before the first step finds it", async () => {
    show(own({ lifecycle_state: "SUBMITTED" }), ALL, AUTHOR);
    api.capGetAlert.mockReset();
    api.capGetAlert.mockReturnValue(accountChanged());
    fireEvent.change(screen.getByLabelText(AUDIT_NOTE), {
      target: { value: "Checked with the radar" },
    });
    await take("Approve and publish", "Publish real warning");

    expect(await screen.findByText(SIGNED_IN_NOW)).toBeVisible();
    expect(api.capApproveAlert).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.getByLabelText(AUDIT_NOTE)).toHaveValue(
      "Checked with the radar"
    );
  });

  it("takes no further step from a page whose first step was done", async () => {
    acceptAll();
    api.capApproveAlert.mockReturnValue(accountChanged());
    show(own({ lifecycle_state: "DRAFT" }), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");

    expect(await screen.findByText(SIGNED_IN_NOW)).toBeVisible();
    expect(api.capSubmitAlert).toHaveBeenCalledOnce();
    expect(screen.queryByText(TRY_HERE)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(STANDS);
    expect(
      screen.getByRole("button", { name: "Load this page again" })
    ).toBeEnabled();
    const again = screen.getByRole("button", { name: "Approve and publish" });
    expect(again).toBeDisabled();
    fireEvent.click(again);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("keeps the page and the reason after an emergency publish that was not done", async () => {
    api.capEmergencyPublishAlert.mockReturnValue(accountChanged());
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    fireEvent.change(screen.getByLabelText(REASON), {
      target: { value: "Flash flood under way" },
    });
    await confirm("Confirm emergency publish");

    expect(await screen.findByText(SIGNED_IN_NOW)).toBeVisible();
    expect(router.refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Emergency publish"));
    expect(screen.getByLabelText(REASON)).toHaveValue("Flash flood under way");
  });

  it("says so when the check was the first to find it", async () => {
    api.capValidateAlert.mockReturnValue(accountChanged());
    show(deskAlert());
    expect(
      await screen.findByText(
        "The check was not made: Ben Next is signed in now."
      )
    ).toBeVisible();
  });
});

describe("two-step sign-in is missing by then", () => {
  const NO_CODE = "Not done: your sign-in did not use your authenticator.";
  const NEW_TAB = { name: "Sign in (opens a new tab)" };

  function noTwoStep() {
    const error = Object.assign(new Error("failed"), {
      data: {
        detail:
          "Sign in again with your authenticator or recovery code before using privileged staff tools",
      },
      name: "ResponseError",
      status: 403,
    });
    return { unwrap: () => Promise.reject(error) };
  }

  it("says that nothing was published, and keeps the page and the reason", async () => {
    api.capEmergencyPublishAlert.mockReturnValue(noTwoStep());
    show(deskAlert());
    fireEvent.click(screen.getByText("Emergency publish"));
    fireEvent.change(screen.getByLabelText(REASON), {
      target: { value: "Flash flood under way" },
    });
    await confirm("Confirm emergency publish");

    expect(await screen.findByText(NO_CODE)).toBeVisible();
    expect(screen.getByText(TRY_HERE)).toBeVisible();
    expect(screen.getByRole("link", NEW_TAB)).toHaveAttribute(
      "target",
      "_blank"
    );
    // Read again, the page would be the sign-in page.
    expect(router.refresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Emergency publish"));
    expect(screen.getByLabelText(REASON)).toHaveValue("Flash flood under way");
  });

  it("does not ask to load the page again when the read before the first step finds it", async () => {
    show(own({ lifecycle_state: "SUBMITTED" }), ALL, AUTHOR);
    api.capGetAlert.mockReset();
    api.capGetAlert.mockReturnValue(noTwoStep());
    fireEvent.change(screen.getByLabelText(AUDIT_NOTE), {
      target: { value: "Checked with the radar" },
    });
    await take("Approve and publish", "Publish real warning");

    expect(await screen.findByText(NO_CODE)).toBeVisible();
    expect(screen.getByText(TRY_HERE)).toBeVisible();
    expect(screen.getByRole("alert")).not.toHaveTextContent("Reload the page");
    expect(api.capApproveAlert).not.toHaveBeenCalled();
    expect(screen.getByLabelText(AUDIT_NOTE)).toHaveValue(
      "Checked with the radar"
    );
  });

  it("takes no further step from a page whose first step was done", async () => {
    acceptAll();
    api.capApproveAlert.mockReturnValue(noTwoStep());
    show(own({ lifecycle_state: "DRAFT" }), ALL, AUTHOR);
    await take("Approve and publish", "Publish real warning");

    expect(await screen.findByText(NO_CODE)).toBeVisible();
    expect(screen.queryByText(TRY_HERE)).toBeNull();
    const notice = screen.getByRole("alert");
    expect(notice).toHaveTextContent(STANDS);
    expect(notice).toHaveTextContent("with your authenticator or a recovery");
    expect(notice).not.toHaveTextContent("somebody else");
    expect(
      screen.getByRole("button", { name: "Load this page again" })
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Approve and publish" })
    ).toBeDisabled();
    expect(screen.getByText("Load this page again first")).toBeVisible();
    expect(
      screen.queryByText("Wait for the current step to finish")
    ).toBeNull();
    expect(router.refresh).not.toHaveBeenCalled();
  });
});
