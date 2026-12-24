import type {
  CapEventIconItem,
  CapEventIconsPublic,
} from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EventTermNote } from "@/components/desk/event-term-note";
import { ReadinessChecklist } from "@/components/desk/live-preview";

const TERM = {
  code: "OET-042",
  event: "flash flood warning",
  icon: {
    shapes: [{ attributes: { d: "M1 1" }, tag: "path" }],
    view_box: "0 0 48 48",
  },
  term: "flash flood",
} as unknown as CapEventIconItem;
const CATALOGUE = {
  credit: "Source: OCHA",
  credit_url: "https://example.org/credit",
  enabled: true,
  items: [TERM],
} as unknown as CapEventIconsPublic;

const TERM_LINE = /OASIS event term:/u;
const NEEDS_EVENT = /every warning needs a standard OASIS event term/u;
const CREDIT = /CC BY 3\.0 IGO/u;
const CHECK = /Event has a standard OASIS event term/u;
const CHECKLIST = {
  hasArea: true,
  hasExpiry: true,
  hasLevel: true,
  hasMessage: true,
  riskAssessed: true,
  status: "Actual",
} as const;

describe("EventTermNote", () => {
  it("shows the term, its code, its icon and the credit", () => {
    const { container } = render(
      <EventTermNote eventTerms={CATALOGUE} term={TERM} />
    );
    expect(screen.getByText(TERM_LINE).textContent).toContain(
      "flash flood (OET-042)"
    );
    expect(container.querySelector("svg path")).not.toBeNull();
    expect(screen.getByText(CREDIT)).toBeDefined();
  });

  it("asks for an event when none is typed", () => {
    render(<EventTermNote eventTerms={CATALOGUE} term={null} />);
    expect(screen.getByRole("status").textContent).toMatch(NEEDS_EVENT);
  });

  it("shows nothing while the flag is off", () => {
    const { container } = render(<EventTermNote term={null} />);
    expect(container.textContent).toBe("");
  });
});

describe("ReadinessChecklist event term", () => {
  it("lists the event-term check only while the flag is on", () => {
    const { rerender } = render(<ReadinessChecklist {...CHECKLIST} />);
    expect(screen.queryByText(CHECK)).toBeNull();
    rerender(<ReadinessChecklist {...CHECKLIST} hasEventTerm={false} />);
    expect(screen.getByText(CHECK)).toBeDefined();
  });
});
