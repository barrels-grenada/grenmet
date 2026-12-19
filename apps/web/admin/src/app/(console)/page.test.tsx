import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ requireGate: vi.fn() }));
const data = vi.hoisted(() => ({ loadDashboard: vi.fn() }));

vi.mock("@/lib/staff-gate", () => gate);
vi.mock("@/lib/dashboard-data", () => data);
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_RELEASE: "v-test" } }));
vi.mock("@/components/passkey-step-up-return", () => ({
  PasskeyStepUpReturn: () => null,
}));

const { default: OverviewPage } = await import("./page");

const staff = {
  status: "staff",
  accessToken: "tok",
  email: "me@barrels.gd",
  isSuperuser: true,
  keys: [],
  name: "Me",
};
const hidden = { kind: "hidden" } as const;

const RE_1 = /Release v-test\./u;

describe("overview page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.requireGate.mockResolvedValue(staff);
  });

  it("draws every section a superuser has", async () => {
    data.loadDashboard.mockResolvedValue({
      status: {
        kind: "ready",
        value: [
          {
            id: "worker",
            label: "Background worker",
            value: "Unknown",
            status: "Not exposed.",
            attention: false,
          },
        ],
      },
      decisions: {
        kind: "ready",
        value: { exact: true, failed: 0, total: 0, items: [] },
      },
      audit: { kind: "ready", value: [] },
      billing: {
        kind: "ready",
        value: {
          asOf: "2026-12-19",
          outstanding: "XCD 0.00",
          overdue: "XCD 0.00",
          overdueInvoices: 0,
        },
      },
    });
    render(await OverviewPage());
    expect(
      screen.getByRole("heading", { level: 1, name: "Overview" })
    ).toBeInTheDocument();
    expect(screen.getByText(RE_1)).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "System status" })
    ).toBeInTheDocument();
    for (const name of ["Needs a decision", "Audit", "Billing"]) {
      expect(
        screen.getByRole("heading", { level: 2, name })
      ).toBeInTheDocument();
    }
  });

  it("leaves out sections the person has no key for", async () => {
    data.loadDashboard.mockResolvedValue({
      status: hidden,
      decisions: hidden,
      audit: { kind: "ready", value: [] },
      billing: hidden,
    });
    render(await OverviewPage());
    expect(
      screen.getByRole("heading", { level: 2, name: "Audit" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Billing" })).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Needs a decision" })
    ).toBeNull();
    expect(screen.queryByRole("region", { name: "System status" })).toBeNull();
  });

  it("points a person with no summary at the sidebar", async () => {
    data.loadDashboard.mockResolvedValue({
      status: hidden,
      decisions: hidden,
      audit: hidden,
      billing: hidden,
    });
    render(await OverviewPage());
    expect(
      screen.getByText("Choose a section from the sidebar.")
    ).toBeInTheDocument();
  });

  it("refuses a person who is not staff, and reads nothing", async () => {
    gate.requireGate.mockResolvedValue({ status: "refused", email: "x@y.z" });
    render(await OverviewPage());
    expect(
      screen.getByRole("heading", { name: "Barrels staff only" })
    ).toBeInTheDocument();
    expect(data.loadDashboard).not.toHaveBeenCalled();
  });
});
