import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deskAlert, deskInfo } from "@/test/desk-alert.fixture";
import { staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ requireDeskGate: vi.fn() }));
const api = vi.hoisted(() => ({
  getIntegrations: vi.fn(),
  listAlerts: vi.fn(),
  listInForce: vi.fn(),
  listReviewPending: vi.fn(),
}));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/desk/api", () => api);
vi.mock("@/lib/report-error", () => report);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import Loading from "./loading";
import DeskBoard from "./page";

const LIVE = deskAlert({
  id: "bbbbbbbb-2222-4333-8444-555555555555",
  info: [deskInfo({ headline: "Strong wind for St David" })],
  lifecycle_state: "PUBLISHED",
});

beforeEach(() => {
  vi.clearAllMocks();
  gate.requireDeskGate.mockResolvedValue(staffGate());
  api.listAlerts.mockImplementation(async (_token: string, state: string) => ({
    data: state === "PUBLISHED" ? [LIVE] : [],
  }));
  api.listInForce.mockResolvedValue({ count: 1, data: [LIVE] });
  api.listReviewPending.mockResolvedValue({ count: 3, data: [] });
  api.getIntegrations.mockResolvedValue({
    job_events: [],
    webhooks: [{ name: "Radio", status: "ACTIVE" }],
  });
});

describe("/desk (board)", () => {
  it("shows the loading state", () => {
    render(<Loading />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading the warning board"
    );
  });

  it("shows the refusal for a staff account without CAP access", async () => {
    gate.requireDeskGate.mockResolvedValue({
      email: "x@example.test",
      status: "refused",
    });
    render(await DeskBoard());
    expect(
      screen.getByRole("heading", { name: "No access to CAP warnings" })
    ).toBeInTheDocument();
  });

  it("shows a warning in force that the newest published messages left out", async () => {
    api.listAlerts.mockResolvedValue({ data: [] });
    render(await DeskBoard());
    expect(screen.getByText("Strong wind for St David")).toBeInTheDocument();
  });

  it("never says none is in force when not all of them were loaded", async () => {
    api.listInForce.mockResolvedValue({ count: 3, data: [] });
    render(await DeskBoard());
    expect(
      screen.queryByText("No published alerts are in force.")
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("Showing 0 of 3 published alerts in force.")
    ).toBeInTheDocument();
  });

  it("takes the Review pending count from the server, not the loaded cards", async () => {
    render(await DeskBoard());
    expect(
      screen.getByRole("button", { name: "Review pending (3)" })
    ).toBeInTheDocument();
  });

  it("shows a Cancel message awaiting review that the published list left out", async () => {
    const cancel = deskAlert({
      id: "dddddddd-2222-4333-8444-555555555555",
      info: [],
      lifecycle_state: "PUBLISHED",
      msg_type: "Cancel",
      references: [],
      review_pending: true,
    });
    api.listReviewPending.mockResolvedValue({ count: 3, data: [cancel] });
    render(await DeskBoard());
    fireEvent.click(screen.getByRole("button", { name: "Review pending (3)" }));
    expect(
      screen.getByRole("link", { name: "Cancel message without its warning" })
    ).toHaveAttribute("href", `/desk/alerts/${cancel.id}`);
    expect(screen.getByRole("status")).toHaveTextContent(
      "2 more could not be shown on this board."
    );
  });

  it("falls back to the loaded cards when the count cannot be read", async () => {
    api.listReviewPending.mockRejectedValue(new Error("down"));
    render(await DeskBoard());
    expect(
      screen.getByRole("button", { name: "Review pending (0)" })
    ).toBeInTheDocument();
    expect(report.reportError).toHaveBeenCalled();
  });

  it("shows unavailable and reports an unexpected failure", async () => {
    const boom = new Error("down");
    api.listAlerts.mockRejectedValue(boom);
    render(await DeskBoard());
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The warning board could not be loaded"
    );
    expect(report.reportError).toHaveBeenCalledWith(boom, "cap-desk-board");
  });

  it("gives New warning a 44px target when the account may create", async () => {
    render(await DeskBoard());
    const link = screen.getByRole("link", { name: "New warning" });
    expect(link.classList.contains("min-h-11")).toBe(true);
  });

  it("shows every stage with its empty message and the loaded alerts", async () => {
    render(await DeskBoard());
    expect(screen.getByText("No drafts.")).toBeInTheDocument();
    expect(screen.getByText("Strong wind for St David")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Strong wind for St David" })
    ).toHaveAttribute("href", `/desk/alerts/${LIVE.id}`);
  });

  it("shows the ended stage from expired and cancelled alerts", async () => {
    api.listAlerts.mockImplementation(async (_t: string, state: string) => ({
      data:
        state === "CANCELLED"
          ? [
              deskAlert({
                id: "cccccccc-2222-4333-8444-555555555555",
                info: [deskInfo({ headline: "Cancelled swell warning" })],
                lifecycle_state: "CANCELLED",
              }),
            ]
          : [],
    }));
    render(await DeskBoard());
    expect(screen.getByText("Cancelled swell warning")).toBeInTheDocument();
    expect(api.listAlerts).toHaveBeenCalledWith(expect.anything(), "EXPIRED");
  });

  it("shows channel health when the account may read integrations", async () => {
    render(await DeskBoard());
    expect(screen.getByText("Webhook Radio: enabled")).toBeInTheDocument();
  });

  it("skips the channel read without cap.integrations.read", async () => {
    const gateValue = staffGate();
    gate.requireDeskGate.mockResolvedValue({
      ...gateValue,
      permissions: { ...gateValue.permissions, integrationsRead: false },
    });
    render(await DeskBoard());
    expect(api.getIntegrations).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("list", { name: "Outbound channels" })
    ).toBeNull();
  });

  it("keeps the board when the channel read fails and says so", async () => {
    api.getIntegrations.mockRejectedValue(new Error("down"));
    render(await DeskBoard());
    expect(screen.getByRole("status")).toHaveTextContent("not an all-clear");
    expect(screen.getByText("Strong wind for St David")).toBeInTheDocument();
    expect(report.reportError).toHaveBeenCalled();
  });
});
