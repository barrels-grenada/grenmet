import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithGmsCatalogue as render } from "@/test/with-gms-catalogue";
import { LivePreview, ReadinessChecklist } from "./live-preview";

const CONTACT = "meteorology@gaa.gd; 1-473-444-4142";

describe("LivePreview contact line (#1365)", () => {
  it("renders the address in its own element with the same visible text", () => {
    render(
      <LivePreview
        areaDesc=""
        contact={CONTACT}
        description=""
        effective=""
        expires=""
        headline="Heavy rain"
        instruction=""
        senderName="Grenada Meteorological Service"
        severity="Severe"
        urgency="Immediate"
      />
    );
    const address = screen.getByText("meteorology@gaa.gd", {
      selector: "span",
    });
    expect(address.textContent).toBe("meteorology@gaa.gd");
    expect(address.closest("div")?.textContent).toBe(
      `Issued by Grenada Meteorological Service · ${CONTACT}`
    );
  });
});

describe("ReadinessChecklist status line", () => {
  it.each([
    ["Actual", "Status is Actual: a real warning"],
    ["Exercise", "Status is Exercise: practice, not a real warning"],
    ["Test", "Status is Test: practice, not a real warning"],
    ["System", "Status is System: not shown to the public"],
    ["Draft", "Status is Draft: not shown to the public"],
  ] as const)("shows %s as information, never as missing", (status, text) => {
    render(
      <ReadinessChecklist
        hasArea={false}
        hasExpiry={false}
        hasLevel={false}
        hasMessage={false}
        riskAssessed={false}
        status={status}
      />
    );
    const lines = screen.getAllByRole("listitem");
    const ticked = lines.filter((line) => line.querySelector("svg"));
    expect(ticked.map((line) => line.textContent)).toEqual([text]);
  });
});
