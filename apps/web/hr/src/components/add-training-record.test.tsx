import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AddTrainingRecord } from "./add-training-record";

vi.mock("@/app/[orgSlug]/training/actions", () => ({
  addTrainingRecordAction: vi.fn(),
}));

const ANA = "33333333-3333-4333-8333-333333333333";
const BEN = "55555555-5555-4555-8555-555555555555";

describe("AddTrainingRecord", () => {
  it("starts empty when the person changes (keyed by the page)", () => {
    const { rerender } = render(
      <AddTrainingRecord key={ANA} orgSlug="gaa" userId={ANA} />
    );
    fireEvent.change(screen.getByLabelText("Course"), {
      target: { value: "Fire safety" },
    });
    expect(screen.getByLabelText("Course")).toHaveValue("Fire safety");

    rerender(<AddTrainingRecord key={BEN} orgSlug="gaa" userId={BEN} />);
    expect(screen.getByLabelText("Course")).toHaveValue("");
  });
});
