import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { codedReport } from "@/test/coded-report";
import type { LiveState, ReportRow } from "./eregister-reports";
import { LatestReports } from "./eregister-reports";

const SAMPLE_BADGE = /Sample data/u;

const synop = [
  { id: "a", observed: "2026-07-07 23:00", message: "AAXX latest" },
  { id: "b", observed: "2026-07-07 22:00", message: "AAXX older" },
] satisfies [ReportRow, ReportRow];

function renderReports(state: LiveState = "ready", rows: ReportRow[] = synop) {
  render(
    <LatestReports
      reports={{
        SYNOP: { rows, state },
        METAR: { rows: [], state },
        SPECI: { rows: [], state },
      }}
    />
  );
}

it("does not show rows while the live read is still loading", () => {
  renderReports("loading");
  expect(screen.getByText("Loading SYNOP reports…")).toBeTruthy();
  expect(screen.queryByText(codedReport("AAXX latest"))).toBeNull();
});

it("shows an error, not sample rows, when the register is unavailable", () => {
  renderReports("unavailable");
  expect(screen.getByRole("alert").textContent).toContain(
    "SYNOP reports are unavailable"
  );
  expect(screen.queryByText(codedReport("AAXX latest"))).toBeNull();
  expect(screen.queryByText(SAMPLE_BADGE)).toBeNull();
});

it("shows only the latest report until history is opened", () => {
  renderReports();
  const latest = screen.getByText(codedReport("AAXX latest"));
  expect(latest).toHaveClass("whitespace-pre-wrap");
  expect(latest).not.toHaveClass("overflow-x-auto");
  expect(latest).not.toHaveAttribute("tabindex");
  expect(screen.queryByText(codedReport("AAXX older"))).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "View all (2)" }));
  const older = screen.getByText(codedReport("AAXX older"));
  // A long report wraps between its groups instead of widening the table.
  expect(older).toHaveClass("whitespace-pre-wrap");
  expect(older.querySelectorAll("span.whitespace-nowrap")).toHaveLength(2);
});

it("shows the restored report as latest and keeps the rejected row in history", () => {
  const [latest, older] = synop;
  const rejected = { ...latest, id: "correction", message: "AAXX rejected" };
  renderReports("ready", [
    { ...rejected, state: "rejected" },
    { ...latest, state: "accepted" },
    older,
  ]);

  expect(screen.getByText("Latest · 2026-07-07 23:00 UTC")).toBeVisible();
  expect(screen.getByText(codedReport(latest.message))).toBeVisible();
  expect(screen.queryByText(codedReport(rejected.message))).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "View all (3)" }));
  expect(
    screen.getByText(codedReport(rejected.message)).closest("tr")
  ).toHaveTextContent("Rejected");
});

it("offers history without a latest line when every row was superseded", () => {
  renderReports("ready", [{ ...synop[0], state: "superseded" }]);
  expect(screen.queryByText("Latest · 2026-07-07 23:00 UTC")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "View all (1)" }));
  expect(
    screen.getByText(codedReport(synop[0].message)).closest("tr")
  ).toHaveTextContent("Superseded");
});

it("says so when a report type has no records", () => {
  renderReports();
  fireEvent.click(screen.getByRole("tab", { name: "SPECI" }));
  expect(screen.getByText("No SPECI reports recorded.")).toBeTruthy();
});
