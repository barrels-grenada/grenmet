import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  AuditPanel,
  BillingPanel,
  DecisionsPanel,
  StatusTiles,
} from "./dashboard-panels";

const decision = {
  id: "d1",
  kind: "Organiser verification",
  title: "Clean Isle Services Ltd",
  detail: "asked 3 days ago",
  since: "2026-12-16T10:00:00Z",
  href: "/moderation/org-1",
};

const RE_1 = /Organiser verification · asked 3 days ago/u;
const RE_2 = /Showing 1 of up to 12 waiting/u;
const RE_3 = /may be missing/u;
const RE_4 = /could not be read/u;

const RE_5 = /audit log could not be read/iu;
const RE_6 = /Billing could not be read/u;

describe("StatusTiles", () => {
  it("writes OK, Problem and Unknown, with what was seen", () => {
    render(
      <StatusTiles
        tiles={[
          {
            id: "api-liveness",
            label: "API process",
            value: "OK",
            status: "Running.",
            attention: false,
          },
          {
            id: "api-readiness",
            label: "API and database",
            value: "Problem",
            status: "Not ready.",
            attention: true,
          },
          {
            id: "worker",
            label: "Background worker",
            value: "Unknown",
            status: "Not exposed.",
            attention: false,
          },
        ]}
      />
    );
    const region = screen.getByRole("region", { name: "System status" });
    expect(within(region).getByText("OK")).toBeInTheDocument();
    expect(within(region).getByText("Problem")).toBeInTheDocument();
    expect(within(region).getByText("Unknown")).toBeInTheDocument();
    expect(within(region).getByText("Not ready.")).toBeInTheDocument();
  });
});

describe("DecisionsPanel", () => {
  it("lists each decision with a labelled Review link", () => {
    render(
      <DecisionsPanel
        section={{
          kind: "ready",
          value: { exact: true, failed: 0, total: 1, items: [decision] },
        }}
      />
    );
    expect(
      screen.getByRole("heading", { name: "Needs a decision" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Review Clean Isle Services Ltd" })
    ).toHaveAttribute("href", "/moderation/org-1");
    expect(screen.getByText(RE_1)).toBeInTheDocument();
  });

  it("says nothing is waiting instead of hiding the section", () => {
    render(
      <DecisionsPanel
        section={{
          kind: "ready",
          value: { exact: true, failed: 0, total: 0, items: [] },
        }}
      />
    );
    expect(
      screen.getByText("Nothing is waiting for a decision.")
    ).toBeInTheDocument();
  });

  it("says when more are waiting than shown", () => {
    render(
      <DecisionsPanel
        section={{
          kind: "ready",
          value: { exact: false, failed: 0, total: 12, items: [decision] },
        }}
      />
    );
    expect(screen.getByText(RE_2)).toBeInTheDocument();
  });

  it("warns that the list may be incomplete when one queue failed", () => {
    render(
      <DecisionsPanel
        section={{
          kind: "ready",
          value: { exact: true, failed: 1, total: 0, items: [] },
        }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(RE_3);
    expect(screen.queryByText("Nothing is waiting for a decision.")).toBeNull();
  });

  it("never reads a failed read as all clear", () => {
    render(<DecisionsPanel section={{ kind: "unavailable" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent(RE_4);
  });
});

describe("AuditPanel", () => {
  it("shows the last hour with times", () => {
    render(
      <AuditPanel
        section={{
          kind: "ready",
          value: [{ id: "a", time: "10:38", text: "Flag: update by Ada" }],
        }}
      />
    );
    expect(screen.getByText("10:38")).toBeInTheDocument();
    expect(screen.getByText("Flag: update by Ada")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open the audit log" })
    ).toHaveAttribute("href", "/audit");
  });

  it("says when nothing was recorded", () => {
    render(<AuditPanel section={{ kind: "ready", value: [] }} />);
    expect(
      screen.getByText("Nothing was recorded in the last hour.")
    ).toBeInTheDocument();
  });

  it("reports an unreadable log", () => {
    render(<AuditPanel section={{ kind: "unavailable" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent(RE_5);
  });
});

describe("BillingPanel", () => {
  it("shows outstanding, overdue and the overdue count", () => {
    render(
      <BillingPanel
        section={{
          kind: "ready",
          value: {
            asOf: "2026-12-19",
            outstanding: "XCD 10.00",
            overdue: "XCD 2.00",
            overdueInvoices: 3,
          },
        }}
      />
    );
    expect(screen.getByText("XCD 10.00")).toBeInTheDocument();
    expect(screen.getByText("XCD 2.00")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(
      screen.getByText("Open invoices as of 2026-12-19")
    ).toBeInTheDocument();
  });

  it("reports unreadable billing", () => {
    render(<BillingPanel section={{ kind: "unavailable" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent(RE_6);
  });
});
