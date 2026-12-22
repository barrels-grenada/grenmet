import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  DISSEMINATION_RECORDER_ID,
  DISSEMINATION_RECORDER_NAME,
  disseminationEntry,
} from "@/test/desk-dissemination.fixture";

vi.mock("@/components/desk/dissemination-form", () => ({
  DisseminationForm: () => <button type="button">Dissemination form</button>,
}));

import { DisseminationLog } from "./dissemination-log";

const ALERT_ID = "11111111-2222-4333-8444-555555555555";
const WHO = { name: "Who was told" };
const RECORD_FORM = { name: "Dissemination form" };

describe("DisseminationLog", () => {
  it("is a section named 'Who was told'", () => {
    render(
      <DisseminationLog alertId={ALERT_ID} canRecord={false} entries={[]} />
    );
    expect(screen.getByRole("region", WHO)).toBeInTheDocument();
  });

  it("says nothing is recorded yet when the log is empty", () => {
    render(
      <DisseminationLog alertId={ALERT_ID} canRecord={false} entries={[]} />
    );
    expect(screen.getByRole("region", WHO)).toHaveTextContent(
      "Nothing is recorded yet."
    );
  });

  it("says the log could not be loaded, and that this is not proof nobody was told, when the read failed", () => {
    render(
      <DisseminationLog alertId={ALERT_ID} canRecord={false} entries={null} />
    );
    const section = screen.getByRole("region", WHO);
    expect(section).toHaveTextContent("could not be loaded");
    expect(section).toHaveTextContent("does not mean that nobody was told");
    expect(section).not.toHaveTextContent("Nothing is recorded yet.");
  });

  it("states each entry's channel in words, recipient, note, Grenada time and recorder, never the raw user id", () => {
    render(
      <DisseminationLog
        alertId={ALERT_ID}
        canRecord={false}
        entries={[disseminationEntry()]}
      />
    );
    const section = screen.getByRole("region", WHO);
    expect(section).toHaveTextContent("Phone");
    expect(section).toHaveTextContent("Duty officer, airport tower");
    expect(section).toHaveTextContent("Airport duty desk confirmed receipt");
    expect(section).toHaveTextContent("21 Dec 2026, 14:30 AST");
    expect(section).toHaveTextContent(
      `Recorded by: ${DISSEMINATION_RECORDER_NAME}`
    );
    expect(section).not.toHaveTextContent("Staff member");
    expect(section).not.toHaveTextContent(DISSEMINATION_RECORDER_ID);
  });

  it("says 'Staff member' when the API knows no name for the recorder", () => {
    for (const recorded_by_name of [null, undefined]) {
      const view = render(
        <DisseminationLog
          alertId={ALERT_ID}
          canRecord={false}
          entries={[disseminationEntry({ recorded_by_name })]}
        />
      );
      const section = screen.getByRole("region", WHO);
      expect(section).toHaveTextContent("Recorded by: Staff member");
      expect(section).not.toHaveTextContent(DISSEMINATION_RECORDER_ID);
      view.unmount();
    }
  });

  it("shows the record form only when canRecord is true, and the entries either way", () => {
    const entries = [disseminationEntry()];
    const { unmount } = render(
      <DisseminationLog alertId={ALERT_ID} canRecord entries={entries} />
    );
    expect(screen.getByRole("button", RECORD_FORM)).toBeInTheDocument();
    unmount();

    render(
      <DisseminationLog
        alertId={ALERT_ID}
        canRecord={false}
        entries={entries}
      />
    );
    expect(screen.queryByRole("button", RECORD_FORM)).toBeNull();
    expect(screen.getByRole("region", WHO)).toHaveTextContent(
      "Duty officer, airport tower"
    );
  });
});
