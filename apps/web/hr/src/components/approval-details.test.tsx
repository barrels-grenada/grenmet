import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { RequestFacts } from "@/components/approval-details";

it("puts dates and codes in plain words, and shows nothing without facts", () => {
  const page = render(
    <RequestFacts
      facts={[
        { label: "Exchange with", value: "Test Person" },
        { kind: "date", label: "Date to give away", value: "2027-03-01" },
        { kind: "code", label: "Kind of exchange", value: "TEMPORARY" },
      ]}
    />
  );
  expect(screen.getByText("Test Person")).toBeTruthy();
  expect(screen.getByText("Temporary")).toBeTruthy();
  expect(screen.queryByText("2027-03-01")).toBeNull();
  page.rerender(<RequestFacts facts={undefined} />);
  expect(page.container.textContent).toBe("");
});
