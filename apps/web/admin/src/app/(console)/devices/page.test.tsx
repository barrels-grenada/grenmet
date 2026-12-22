import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { visibleNav } from "@/components/console-nav";
import { accessForPath, canOpen } from "@/lib/console-access";
import { contactText, deviceState } from "@/lib/push-agents";

const api = vi.hoisted(() => ({
  listDeviceOrganisations: vi.fn(),
  listDevices: vi.fn(),
}));
const gate = vi.hoisted(() => ({ requireGate: vi.fn() }));
const actions = vi.hoisted(() => ({
  createPairingCodeAction: vi.fn(),
  revokeDeviceAction: vi.fn(),
}));

vi.mock("@/lib/push-agents-api", () => api);
// An async Server Component with tests of its own.
vi.mock("@/components/devices/unused-codes-section", () => ({
  UnusedCodesSection: ({ canCancel }: { canCancel: boolean }) => (
    <p>{canCancel ? "codes with cancel" : "codes only"}</p>
  ),
}));
vi.mock("@/lib/staff-gate", () => gate);
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/report-error", () => report);
vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
}));
vi.mock("./actions", () => actions);
vi.mock("@/app/(console)/step-up-actions", () => ({
  redeemPasskeyStepUpAction: vi.fn(),
  startPasskeyStepUpAction: vi.fn(),
  verifyStepUpAction: vi.fn(),
}));
const rethrow = vi.hoisted(() => (error: unknown) => {
  if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) {
    throw error;
  }
});
vi.mock("next/navigation", () => ({
  unstable_rethrow: rethrow,
  useRouter: () => ({ replace: vi.fn() }),
}));
// The list is an async Server Component; it is rendered on its own below.
vi.mock("@/components/devices/devices-section", () => ({
  DevicesSection: ({ canRevoke }: { canRevoke: boolean }) => (
    <p>{canRevoke ? "list with revoke" : "list only"}</p>
  ),
}));

const { default: DevicesPage } = await import("./page");
const { DeviceList, DevicesSection } = await vi.importActual<
  typeof import("@/components/devices/devices-section")
>("@/components/devices/devices-section");

const STAFF_ONLY = /staff only/iu;
const SUSPENDED = /is suspended/u;
const NONE_PAIRED = /No devices are paired/u;
const NO_DEVICES = /No devices/u;
const PICKER_CUT = /can be chosen here/u;
const REVOKE = /^Revoke Terminal/u;
const NOW = new Date("2026-12-21T18:30:00Z");
const ORG = "org_0123456789abcdef";
const STAFF = {
  status: "staff",
  accessToken: "tok",
  isSuperuser: true,
  keys: [] as string[],
};

function device(extra: Record<string, unknown> = {}) {
  return {
    id: "dev_0123456789abcdef",
    organisation_id: ORG,
    label: "Terminal 1, arrivals hall",
    token_prefix: "a1b2c3d4",
    created_at: "2026-12-01T12:00:00Z",
    expires_at: "2027-12-01T12:00:00Z",
    last_heartbeat_at: "2026-12-21T18:26:00Z",
    revoked_at: null,
    ...extra,
  };
}

async function renderPage(params: Record<string, string> = {}) {
  render(await DevicesPage({ searchParams: Promise.resolve(params) }));
}

function renderList(rows: ReturnType<typeof device>[], canRevoke = true) {
  return render(
    <DeviceList
      canRevoke={canRevoke}
      count={rows.length}
      now={NOW}
      organisationId={ORG}
      organisationName="Example Airfield"
      page={1}
      rows={rows}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  gate.requireGate.mockResolvedValue(STAFF);
  api.listDeviceOrganisations.mockResolvedValue({
    data: [
      { id: ORG, name: "Example Airfield", status: "active" },
      { id: "org_suspended", name: "Example Depot", status: "suspended" },
    ],
  });
});

describe("who sees devices", () => {
  const holder = (...keys: string[]) => ({ isSuperuser: false, keys });
  const urls = (keys: string[]) =>
    visibleNav(holder(...keys)).flatMap((g) => g.items.map((i) => i.url));

  it("hides the menu entry and closes the page without the read key", () => {
    expect(urls(["app.barrels-admin.access"])).not.toContain("/devices");
    expect(urls(["organisations.push_agents.read"])).toContain("/devices");
    expect(canOpen(holder(), accessForPath("/devices"))).toBe(false);
  });

  it("refuses the page itself and reads nothing", async () => {
    gate.requireGate.mockResolvedValue({
      status: "refused",
      email: "someone@example.com",
    });
    await renderPage({ organisation: ORG });
    expect(gate.requireGate).toHaveBeenCalledWith("/devices");
    expect(screen.getByText(STAFF_ONLY)).toBeInTheDocument();
    expect(api.listDeviceOrganisations).not.toHaveBeenCalled();
    expect(api.listDevices).not.toHaveBeenCalled();
  });

  it("offers a reader neither pairing nor revoking", async () => {
    gate.requireGate.mockResolvedValue({
      ...STAFF,
      ...holder("organisations.push_agents.read"),
    });
    await renderPage({ organisation: ORG });
    expect(screen.queryByText("Pair a new device")).not.toBeInTheDocument();
    expect(screen.getByText("list only")).toBeInTheDocument();
    expect(screen.getByText("codes only")).toBeInTheDocument();
  });
});

describe("devices page", () => {
  it("asks for an organisation first", async () => {
    await renderPage();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Choose an organisation to see its devices."
    );
    expect(screen.queryByText("Pair a new device")).not.toBeInTheDocument();
  });

  it("says when the organisation is unknown", async () => {
    await renderPage({ organisation: "org_gone" });
    expect(screen.getByRole("status")).toHaveTextContent("was not found");
  });

  it("offers pairing for an active organisation", async () => {
    await renderPage({ organisation: ORG });
    expect(
      screen.getByRole("button", { name: "Make pairing code" })
    ).toBeEnabled();
    expect(screen.getByText("list with revoke")).toBeInTheDocument();
  });

  it("offers no pairing for a suspended organisation", async () => {
    await renderPage({ organisation: "org_suspended" });
    expect(screen.getByText(SUSPENDED)).toBeInTheDocument();
    // Its unused codes can still be cancelled.
    expect(screen.getByText("codes with cancel")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Make pairing code" })
    ).not.toBeInTheDocument();
  });

  it("says when the organisations cannot be read", async () => {
    api.listDeviceOrganisations.mockRejectedValue(new Error("down"));
    await renderPage();
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
  });

  it("explains a missing organisation permission without a report", async () => {
    api.listDeviceOrganisations.mockRejectedValue(
      Object.assign(new Error("no"), { status: 403 })
    );
    await renderPage();
    expect(screen.getByRole("status")).toHaveTextContent(
      "cannot list organisations"
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(report.reportError).not.toHaveBeenCalled();
  });

  it("says when the picker is cut short", async () => {
    api.listDeviceOrganisations.mockResolvedValue({
      count: 1003,
      data: [{ id: ORG, name: "Example Airfield", status: "active" }],
    });
    await renderPage();
    expect(screen.getByText(PICKER_CUT)).toHaveTextContent(
      "1002 more are not listed"
    );
  });

  it("does not call an organisation beyond the cut not found", async () => {
    api.listDeviceOrganisations.mockResolvedValue({
      count: 1003,
      data: [{ id: ORG, name: "Example Airfield", status: "active" }],
    });
    await renderPage({ organisation: "org_beyond" });
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("one of the 1002 that are not listed");
    expect(status).not.toHaveTextContent("not found");
  });
});

describe("device states", () => {
  it.each([
    [{}, "online", "Last contact 4 minutes ago"],
    [
      { last_heartbeat_at: "2026-12-21T18:20:00Z" },
      "online",
      "Last contact 10 minutes ago",
    ],
    [
      { last_heartbeat_at: "2026-12-21T18:00:00Z" },
      "lost",
      "No contact since 14:00",
    ],
    [
      { last_heartbeat_at: "2026-12-19T18:20:00Z" },
      "lost",
      "No contact since 19 December 2026, 14:20",
    ],
    [{ last_heartbeat_at: null }, "waiting", "No contact yet. Paired"],
    [{ expires_at: "2026-12-21T00:00:00Z" }, "expired", "Last contact 14:26"],
    [{ revoked_at: "2026-12-21T18:27:00Z" }, "revoked", "Last contact 14:26"],
  ])("reads %o as %s", (extra, state, words) => {
    const row = device(extra);
    expect(deviceState(row, NOW)).toBe(state);
    expect(contactText(row, NOW)).toContain(words);
  });

  it("writes each state out next to the device", () => {
    renderList([
      device({ id: "a" }),
      device({ id: "b", last_heartbeat_at: "2026-12-21T18:00:00Z" }),
      device({ id: "c", revoked_at: "2026-12-21T18:27:00Z" }),
    ]);
    for (const label of ["In contact", "Lost contact", "Revoked"]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    // A revoked device cannot be revoked again.
    expect(screen.getAllByRole("button", { name: REVOKE })).toHaveLength(2);
  });

  it("has an empty state", () => {
    renderList([]);
    expect(screen.getByText(NONE_PAIRED)).toBeInTheDocument();
  });

  it("leads back from a page past the end", () => {
    render(
      <DeviceList
        canRevoke
        count={3}
        now={NOW}
        organisationId={ORG}
        organisationName="Example Airfield"
        page={9}
        rows={[]}
      />
    );
    expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute(
      "href",
      `/devices?organisation=${ORG}&page=1`
    );
  });

  it("says when the list cannot be read, and never shows it as empty", async () => {
    api.listDevices.mockRejectedValue(new Error("down"));
    render(
      await DevicesSection({
        accessToken: "tok",
        canRevoke: true,
        organisationId: ORG,
        organisationName: "Example Airfield",
        page: 1,
      })
    );
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
    expect(screen.queryByText(NO_DEVICES)).not.toBeInTheDocument();
  });
});

const NAME = "Revoke Terminal 1, arrivals hall";

/**
 * Opens a device's dialog as a person does: the click focuses the button (fireEvent
 * alone does not), and the dialog has taken the focus before anything is chosen in it.
 * It does so a frame after it opens. Closed sooner, it leaves the focus where it was.
 */
async function openDialog(name: string) {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
  const dialog = await screen.findByRole("alertdialog");
  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true)
  );
}

async function confirmRevoke() {
  await openDialog(NAME);
  fireEvent.click(screen.getByRole("button", { name: "Revoke device" }));
}

const closed = () =>
  waitFor(() =>
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
  );

function list(rows: ReturnType<typeof device>[]) {
  return (
    <DeviceList
      canRevoke
      count={rows.length}
      now={NOW}
      organisationId={ORG}
      organisationName="Example Airfield"
      page={1}
      rows={rows}
    />
  );
}

const row = () => document.getElementById("device-dev_0123456789abcdef");
const revokedRow = () => device({ revoked_at: "2026-12-21T18:27:00Z" });

describe("revoke", () => {
  it("is not offered without the key", () => {
    renderList([device()], false);
    expect(
      screen.queryByRole("button", { name: NAME })
    ).not.toBeInTheDocument();
  });

  it("confirms by name and sends one request for a double click", async () => {
    let finish: (value: unknown) => void = () => undefined;
    actions.revokeDeviceAction.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    renderList([device()]);
    fireEvent.click(screen.getByRole("button", { name: NAME }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Revoke Terminal 1, arrivals hall?");
    expect(dialog).toHaveTextContent("Organisation: Example Airfield");
    expect(screen.getByText("Token:")).toHaveTextContent("Token: a1b2c3d4");
    expect(actions.revokeDeviceAction).not.toHaveBeenCalled();

    const confirm = screen.getByRole("button", { name: "Revoke device" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(actions.revokeDeviceAction).toHaveBeenCalledTimes(1);
    // While it runs nothing closes the step, so the answer has somewhere to go.
    expect(screen.getByRole("button", { name: "Keep it" })).toBeDisabled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    const sent = actions.revokeDeviceAction.mock.calls[0]?.[0] as FormData;
    expect(sent.get("device_id")).toBe("dev_0123456789abcdef");
    finish({ notice: "device-revoked" });
    await closed();
  });

  it("asks for the code at the row, and leaves the focus on it", async () => {
    actions.revokeDeviceAction.mockResolvedValue({
      notice: "step-up-required",
    });
    renderList([device()]);
    await confirmRevoke();
    const input = await screen.findByLabelText("Authenticator code");
    expect(row()).toContainElement(input);
    await closed();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(input).toHaveFocus();
  });

  it("shows a refusal at the row", async () => {
    actions.revokeDeviceAction.mockResolvedValue({
      notice: "device-forbidden",
    });
    renderList([device()]);
    await confirmRevoke();
    const alert = await screen.findByRole("alert");
    expect(row()).toContainElement(alert);
    expect(alert).toHaveTextContent("not allowed to revoke");
  });

  it("moves focus to the row once the button has gone", async () => {
    actions.revokeDeviceAction.mockResolvedValue({ notice: "device-revoked" });
    const view = render(list([device()]));
    await confirmRevoke();
    await closed();
    (document.activeElement as HTMLElement).blur();
    view.rerender(list([revokedRow()]));
    await waitFor(() => expect(row()).toHaveFocus());
    expect(row()).toHaveTextContent("The device is revoked.");
  });

  // The list can be re-read while the dialog is still closing. Unmounted then, the
  // dialog sends the focus to the last button it remembers: another device's.
  it("never moves focus to another device when the row changes mid-close", async () => {
    const other = device({ id: "dev_other", label: "Terminal 2" });
    // An exit animation, which jsdom does not have.
    const proto = Element.prototype as { getAnimations?: () => unknown[] };
    const original = Object.getOwnPropertyDescriptor(proto, "getAnimations");
    proto.getAnimations = function (this: Element) {
      if (!this.hasAttribute("data-ending-style")) return [];
      const finished = new Promise((resolve) => setTimeout(resolve, 100));
      return [{ finished, pending: false, playState: "running" }];
    };
    try {
      actions.revokeDeviceAction.mockResolvedValue({
        notice: "device-revoked",
      });
      const view = render(list([device(), other]));
      await openDialog("Revoke Terminal 2");
      fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
      await closed();
      await confirmRevoke();
      await waitFor(() =>
        expect(screen.getByRole("alertdialog")).toHaveAttribute(
          "data-ending-style"
        )
      );
      view.rerender(list([revokedRow(), other]));
      await closed();
      await waitFor(() => expect(row()).toHaveFocus());
    } finally {
      Reflect.deleteProperty(proto, "getAnimations");
      if (original) Object.defineProperty(proto, "getAnimations", original);
    }
  });

  it("leaves focus alone when it is somewhere else", async () => {
    actions.revokeDeviceAction.mockResolvedValue({ notice: "device-revoked" });
    const tree = (rows: ReturnType<typeof device>[]) => (
      <>
        <input aria-label="elsewhere" />
        {list(rows)}
      </>
    );
    const view = render(tree([device()]));
    await confirmRevoke();
    await closed();
    screen.getByLabelText("elsewhere").focus();
    view.rerender(tree([revokedRow()]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByLabelText("elsewhere")).toHaveFocus();
  });

  it("says an unanswered revoke could not be confirmed", async () => {
    actions.revokeDeviceAction.mockRejectedValue(new TypeError("offline"));
    renderList([device()]);
    await confirmRevoke();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "couldn't confirm it"
    );
  });
});
