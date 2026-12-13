import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveAssignmentsAction } from "@/app/[orgSlug]/roster/actions";
import { RosterEdit } from "@/components/roster-edit";
import type { RosterEditState } from "@/lib/roster-edit-state";

vi.mock("@/app/[orgSlug]/roster/actions", () => ({
  movePeriodAction: vi.fn(),
  saveAssignmentsAction: vi.fn(),
}));

const LAST_DAY = /Last day/u;
const REASON = /Reason for saving anyway/u;
const SCOPE = { departmentId: "dep-1", orgSlug: "gaa", periodId: "p-1" };
const PEOPLE = [
  { name: "Alex Example", userId: "user-a" },
  { name: "Blair Example", userId: "user-b" },
];
const SHIFTS = [{ code: "D", label: "Day", is_active: true }] as never;

const WARNED: RosterEditState = {
  status: "needs-reason",
  message: "1 roster rule warning: give a reason to save anyway",
  values: {
    from: "2026-12-02",
    people: ["user-b"],
    shift: "D",
    to: "2026-12-04",
  },
  warnings: [
    {
      title: "Too many consecutive shifts",
      person: "Blair Example",
      days: "2026-12-02 to 2026-12-08",
      detail: "7 consecutive shifts; maximum is 5",
    },
  ],
};

function renderForm() {
  return render(
    <RosterEdit
      people={PEOPLE}
      periodEnd="2026-12-14"
      periodStart="2026-12-01"
      scope={SCOPE}
      shifts={SHIFTS}
    />
  );
}

beforeEach(() => {
  vi.mocked(saveAssignmentsAction).mockReset();
});

describe("RosterEdit after roster rule warnings (#3869)", () => {
  it("keeps the people, days and shift, lists each warning, then asks for the reason", async () => {
    vi.mocked(saveAssignmentsAction).mockResolvedValue(WARNED);
    renderForm();
    fireEvent.click(screen.getByText("Edit shifts"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Blair Example" }));
    fireEvent.change(screen.getByLabelText("First day"), {
      target: { value: "2026-12-02" },
    });
    fireEvent.change(screen.getByLabelText(LAST_DAY), {
      target: { value: "2026-12-04" },
    });
    fireEvent.change(screen.getByLabelText("Shift"), {
      target: { value: "D" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save shifts" }));

    const warnings = await screen.findByRole("region", {
      name: "Roster rule warnings",
    });
    expect(warnings).toHaveTextContent("Too many consecutive shifts");
    expect(warnings).toHaveTextContent("Blair Example");
    expect(warnings).toHaveTextContent("7 consecutive shifts; maximum is 5");
    expect(screen.getByLabelText(REASON)).toBeRequired();

    await waitFor(() => {
      expect(screen.getByLabelText("First day")).toHaveValue("2026-12-02");
    });
    expect(screen.getByLabelText(LAST_DAY)).toHaveValue("2026-12-04");
    expect(screen.getByLabelText("Shift")).toHaveValue("D");
    expect(
      screen.getByRole("checkbox", { name: "Blair Example" })
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Alex Example" })
    ).not.toBeChecked();
  });
});
