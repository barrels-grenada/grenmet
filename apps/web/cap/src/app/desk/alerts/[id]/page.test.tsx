import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deskAlert } from "@/test/desk-alert.fixture";
import {
  DISSEMINATION_RECORDER_ID,
  DISSEMINATION_RECORDER_NAME,
  disseminationEntry,
  disseminationLog,
  postEventReview,
} from "@/test/desk-dissemination.fixture";
import { staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ requireDeskGate: vi.fn() }));
const api = vi.hoisted(() => ({
  getAlert: vi.fn(),
  getAlertAudit: vi.fn(),
  getAlertDelivery: vi.fn(),
  getAlertDissemination: vi.fn(),
}));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/desk/api", () => api);
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/report-error", () => report);
vi.mock("@/components/desk/alert-actions", () => ({
  AlertActions: () => null,
}));
vi.mock("@/components/desk/retry-delivery-button", () => ({
  RetryDeliveryButton: () => <button type="button">Retry channel</button>,
}));
vi.mock("@/components/desk/duplicate-alert-button", () => ({
  DuplicateAlertButton: () => null,
}));
vi.mock("@/components/desk/dissemination-form", () => ({
  DisseminationForm: () => <button type="button">Dissemination form</button>,
}));
vi.mock("@/components/desk/post-event-review-form", () => ({
  PostEventReviewForm: () => (
    <button type="button">Post-event review form</button>
  ),
}));

import DeskAlertPage from "./page";

const ID = "11111111-2222-4333-8444-555555555555";
const DELIVERY_UNAVAILABLE = /Delivery status could not be loaded/u;
const AUDIT_UNAVAILABLE = /The audit history could not be loaded/u;
const DISSEMINATION_UNAVAILABLE = /could not be loaded/u;

function page() {
  return DeskAlertPage({ params: Promise.resolve({ id: ID }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  gate.requireDeskGate.mockResolvedValue(staffGate());
  api.getAlertAudit.mockResolvedValue({
    count: 0,
    data: [],
    page: 1,
    size: 50,
  });
  api.getAlertDelivery.mockResolvedValue({ alert_id: ID, channels: [] });
  api.getAlertDissemination.mockResolvedValue(disseminationLog());
});

describe("/desk/alerts/[id] delivery", () => {
  const FAILED = {
    alert_id: ID,
    channels: [
      { attempts: 5, key: "push", label: "Browser push", status: "failed" },
    ],
  };

  it("offers Retry on a failed channel only while the alert is published", async () => {
    api.getAlertDelivery.mockResolvedValue(FAILED);
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, lifecycle_state: "PUBLISHED" })
    );
    const { unmount } = render(await page());
    expect(screen.getByText("Retry channel")).toBeTruthy();
    unmount();
    for (const state of ["CANCELLED", "EXPIRED"] as const) {
      api.getAlert.mockResolvedValue(
        deskAlert({ id: ID, lifecycle_state: state })
      );
      const view = render(await page());
      expect(screen.queryByText("Retry channel")).toBeNull();
      view.unmount();
    }
  });

  it("still loads, with a plain notice, when the delivery read fails", async () => {
    api.getAlert.mockResolvedValue(deskAlert({ id: ID }));
    api.getAlertDelivery.mockRejectedValue(new Error("down"));
    render(await page());
    expect(screen.getByText(DELIVERY_UNAVAILABLE)).toBeTruthy();
    expect(report.reportError).toHaveBeenCalled();
  });
});

describe("/desk/alerts/[id] CAP XML link", () => {
  it("links to the alert's CAP XML when the API has one", async () => {
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, xml_url: "/api/cap/x.xml" })
    );
    render(await page());
    expect(
      screen.getByRole("link", { name: "CAP XML for this alert" })
    ).toHaveAttribute("href", `/desk/alerts/${ID}/xml`);
  });

  it("shows no XML link for an alert that has no XML yet", async () => {
    api.getAlert.mockResolvedValue(deskAlert({ id: ID, xml_url: null }));
    render(await page());
    expect(
      screen.queryByRole("link", { name: "CAP XML for this alert" })
    ).toBeNull();
  });
});

describe("/desk/alerts/[id] audit history", () => {
  const REVIEWER = "33333333-3333-4333-8333-333333333333";

  it("shows this alert's trail with the emergency reason and the state change", async () => {
    api.getAlert.mockResolvedValue(deskAlert({ id: ID }));
    api.getAlertAudit.mockResolvedValue({
      count: 1,
      data: [
        {
          action: "emergency_publish",
          actor_user_id: REVIEWER,
          alert_id: ID,
          created_at: "2026-10-30T12:00:00Z",
          id: "44444444-4444-4444-8444-444444444444",
          next_state: "PUBLISHED",
          note: "Flooding reported on the east coast",
          payload: {},
          previous_state: "DRAFT",
        },
      ],
      page: 1,
      size: 50,
    });
    render(await page());
    const section = screen.getByRole("region", {
      name: "Audit history for this alert",
    });
    expect(section).toHaveTextContent("emergency_publish");
    expect(section).toHaveTextContent("Actor: Staff member");
    expect(section).not.toHaveTextContent(REVIEWER);
    expect(section).toHaveTextContent("Draft → Published");
    expect(section).toHaveTextContent("Flooding reported on the east coast");
    expect(api.getAlertAudit).toHaveBeenCalledWith(expect.any(String), ID);
  });

  it("reads a system action and a first draft in words, never 'None' or a raw id", async () => {
    api.getAlert.mockResolvedValue(deskAlert({ id: ID }));
    api.getAlertAudit.mockResolvedValue({
      count: 2,
      data: [
        {
          action: "expire",
          actor_user_id: null,
          alert_id: ID,
          created_at: "2026-10-31T12:00:00Z",
          id: "55555555-5555-4555-8555-555555555555",
          next_state: "EXPIRED",
          note: null,
          payload: {},
          previous_state: "PUBLISHED",
        },
        {
          action: "create",
          actor_user_id: REVIEWER,
          alert_id: ID,
          created_at: "2026-10-30T11:00:00Z",
          id: "44444444-4444-4444-8444-444444444444",
          next_state: "DRAFT",
          note: null,
          payload: {},
          previous_state: null,
        },
      ],
      page: 1,
      size: 50,
    });
    render(await page());
    const section = screen.getByRole("region", {
      name: "Audit history for this alert",
    });
    expect(section).toHaveTextContent("Actor: System");
    expect(section).toHaveTextContent("Published → Expired");
    expect(section).toHaveTextContent("Actor: Staff member");
    expect(section).toHaveTextContent("Created as a draft");
    expect(section).not.toHaveTextContent("None");
    expect(section).not.toHaveTextContent(REVIEWER);
  });

  it("says so when the alert has no history, instead of hiding the section", async () => {
    api.getAlert.mockResolvedValue(deskAlert({ id: ID }));
    render(await page());
    expect(
      screen.getByText("No audit events are recorded for this alert yet.")
    ).toBeInTheDocument();
  });

  it("links to the full trail filtered to this alert", async () => {
    api.getAlert.mockResolvedValue(deskAlert({ id: ID }));
    render(await page());
    expect(
      screen.getByRole("link", { name: "Full audit history for this alert" })
    ).toHaveAttribute("href", `/desk/audit?alert_id=${ID}`);
  });

  it("keeps the alert on screen and says the trail is unavailable when it cannot be read", async () => {
    api.getAlert.mockResolvedValue(deskAlert({ id: ID }));
    const boom = new Error("audit down");
    api.getAlertAudit.mockRejectedValue(boom);
    render(await page());
    expect(screen.getByText(AUDIT_UNAVAILABLE)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Full audit history for this alert" })
    ).toBeInTheDocument();
    expect(report.reportError).toHaveBeenCalledWith(boom, "cap-desk-audit");
  });
});

describe("/desk/alerts/[id] who was told", () => {
  const WHO = { name: "Who was told" };
  const RECORD_FORM = { name: "Dissemination form" };

  it("lists the entries of a published, an expired and a cancelled alert: channel in words, recipient, note, Grenada time and recorder", async () => {
    api.getAlertDissemination.mockResolvedValue(
      disseminationLog([disseminationEntry()])
    );
    for (const state of ["PUBLISHED", "EXPIRED", "CANCELLED"] as const) {
      api.getAlert.mockResolvedValue(
        deskAlert({ id: ID, lifecycle_state: state })
      );
      const view = render(await page());
      const section = screen.getByRole("region", WHO);
      expect(section).toHaveTextContent("Phone");
      expect(section).toHaveTextContent("Duty officer, airport tower");
      expect(section).toHaveTextContent("Airport duty desk confirmed receipt");
      expect(section).toHaveTextContent("21 Dec 2026, 14:30 AST");
      expect(section).toHaveTextContent(DISSEMINATION_RECORDER_NAME);
      expect(section).not.toHaveTextContent(DISSEMINATION_RECORDER_ID);
      view.unmount();
    }
    expect(api.getAlertDissemination).toHaveBeenCalledWith(
      expect.any(String),
      ID
    );
  });

  it("shows the record form only with cap.dissemination.record, and the entries either way", async () => {
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, lifecycle_state: "PUBLISHED" })
    );
    api.getAlertDissemination.mockResolvedValue(
      disseminationLog([disseminationEntry()])
    );
    const { unmount } = render(await page());
    expect(screen.getByRole("button", RECORD_FORM)).toBeInTheDocument();
    unmount();

    gate.requireDeskGate.mockResolvedValue(
      staffGate({ disseminationRecord: false })
    );
    render(await page());
    expect(screen.queryByRole("button", RECORD_FORM)).toBeNull();
    expect(screen.getByRole("region", WHO)).toHaveTextContent(
      "Duty officer, airport tower"
    );
  });

  it("offers the form with the permission on a published, an expired and a cancelled alert", async () => {
    for (const state of ["PUBLISHED", "EXPIRED", "CANCELLED"] as const) {
      api.getAlert.mockResolvedValue(
        deskAlert({ id: ID, lifecycle_state: state })
      );
      const view = render(await page());
      expect(screen.getByRole("button", RECORD_FORM)).toBeInTheDocument();
      view.unmount();
    }
  });

  it("never shows the section or the form on a draft, submitted or approved alert, even with the permission, and never reads the log", async () => {
    for (const state of ["DRAFT", "SUBMITTED", "APPROVED"] as const) {
      api.getAlert.mockResolvedValue(
        deskAlert({ id: ID, lifecycle_state: state })
      );
      const view = render(await page());
      expect(screen.queryByRole("region", WHO)).toBeNull();
      expect(screen.queryByRole("button", RECORD_FORM)).toBeNull();
      view.unmount();
    }
    expect(api.getAlertDissemination).not.toHaveBeenCalled();
  });

  it("says nothing is recorded yet when the alert has no entries", async () => {
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, lifecycle_state: "PUBLISHED" })
    );
    render(await page());
    expect(screen.getByRole("region", WHO)).toHaveTextContent(
      "Nothing is recorded yet."
    );
  });

  it("says the log could not be loaded, never 'Nothing is recorded yet.', and keeps the headline, delivery and audit panels when the read fails", async () => {
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, lifecycle_state: "PUBLISHED" })
    );
    const boom = new Error("dissemination down");
    api.getAlertDissemination.mockRejectedValue(boom);
    render(await page());
    const section = screen.getByRole("region", WHO);
    expect(section).toHaveTextContent(DISSEMINATION_UNAVAILABLE);
    expect(section).not.toHaveTextContent("Nothing is recorded yet.");
    expect(report.reportError).toHaveBeenCalledWith(
      boom,
      "cap-desk-dissemination"
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Heavy Rainfall Warning" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Delivery by channel" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Audit history for this alert" })
    ).toBeInTheDocument();
  });
});

describe("/desk/alerts/[id] review notes", () => {
  const NOTES = { name: "Review notes" };
  const NOTE_FORM = { name: "Post-event review form" };
  const RECORD_FORM = { name: "Dissemination form" };
  const NONE_YET = "No review note yet.";

  it("shows the notes section and the note form on an expired and a cancelled alert, with the permission", async () => {
    for (const state of ["EXPIRED", "CANCELLED"] as const) {
      api.getAlert.mockResolvedValue(
        deskAlert({ id: ID, lifecycle_state: state })
      );
      const view = render(await page());
      expect(screen.getByRole("region", NOTES)).toBeInTheDocument();
      expect(screen.getByRole("button", NOTE_FORM)).toBeInTheDocument();
      view.unmount();
    }
  });

  it("never shows the notes section or the note form on a draft, submitted, approved or published alert, even with the permission", async () => {
    for (const state of [
      "DRAFT",
      "SUBMITTED",
      "APPROVED",
      "PUBLISHED",
    ] as const) {
      api.getAlert.mockResolvedValue(
        deskAlert({ id: ID, lifecycle_state: state })
      );
      const view = render(await page());
      expect(screen.queryByRole("region", NOTES)).toBeNull();
      expect(screen.queryByRole("button", NOTE_FORM)).toBeNull();
      view.unmount();
    }
  });

  it("shows the note form only with cap.postevent.record: the who-was-told form alone does not show it, and the note permission alone does not show the who-was-told form", async () => {
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, lifecycle_state: "EXPIRED" })
    );
    gate.requireDeskGate.mockResolvedValue(
      staffGate({ postEventRecord: false })
    );
    const first = render(await page());
    expect(screen.queryByRole("button", NOTE_FORM)).toBeNull();
    expect(screen.getByRole("button", RECORD_FORM)).toBeInTheDocument();
    expect(screen.getByRole("region", NOTES)).toBeInTheDocument();
    first.unmount();

    gate.requireDeskGate.mockResolvedValue(
      staffGate({ disseminationRecord: false })
    );
    render(await page());
    expect(screen.getByRole("button", NOTE_FORM)).toBeInTheDocument();
    expect(screen.queryByRole("button", RECORD_FORM)).toBeNull();
  });

  it("lists each note with its Grenada time, recorder and text, with or without the permission", async () => {
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, lifecycle_state: "CANCELLED" })
    );
    api.getAlertDissemination.mockResolvedValue(
      disseminationLog([], [postEventReview()])
    );
    for (const allowed of [true, false]) {
      gate.requireDeskGate.mockResolvedValue(
        staffGate({ postEventRecord: allowed })
      );
      const view = render(await page());
      const section = screen.getByRole("region", NOTES);
      expect(section).toHaveTextContent("21 Dec 2026, 14:35 AST");
      expect(section).toHaveTextContent(DISSEMINATION_RECORDER_NAME);
      expect(section).toHaveTextContent(
        "Rain gauges passed the warning level twice."
      );
      expect(section).not.toHaveTextContent(DISSEMINATION_RECORDER_ID);
      expect(section).not.toHaveTextContent(NONE_YET);
      view.unmount();
    }
  });

  it("says no note is recorded yet on a closed alert with none", async () => {
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, lifecycle_state: "EXPIRED" })
    );
    render(await page());
    expect(screen.getByRole("region", NOTES)).toHaveTextContent(NONE_YET);
  });

  it("says the notes could not be loaded, never 'No review note yet.', and keeps the headline, delivery and audit panels when the read fails", async () => {
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, lifecycle_state: "EXPIRED" })
    );
    const boom = new Error("notes down");
    api.getAlertDissemination.mockRejectedValue(boom);
    render(await page());
    const section = screen.getByRole("region", NOTES);
    expect(section).toHaveTextContent("could not be loaded");
    expect(section).not.toHaveTextContent(NONE_YET);
    expect(report.reportError).toHaveBeenCalledWith(
      boom,
      "cap-desk-dissemination"
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Heavy Rainfall Warning" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Delivery by channel" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Audit history for this alert" })
    ).toBeInTheDocument();
  });

  it("reads the log once on a closed alert, for the entries and the notes together", async () => {
    api.getAlert.mockResolvedValue(
      deskAlert({ id: ID, lifecycle_state: "EXPIRED" })
    );
    render(await page());
    expect(api.getAlertDissemination).toHaveBeenCalledTimes(1);
  });
});
