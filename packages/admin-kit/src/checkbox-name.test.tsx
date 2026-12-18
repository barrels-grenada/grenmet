import { Checkbox } from "@barrelsgd/ui/components/ui/checkbox";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

const ANY_NAME = /.+/u;

// Regression guard for #4235: the shared Checkbox's role="checkbox" element
// is named by its visible label, so call sites need no aria-label workaround.
// Lives here because packages/ui has no DOM test environment (adding one
// would touch the lockfile).
describe("shared Checkbox accessible name", () => {
  it("is named by a wrapping Label", () => {
    render(
      <Label>
        <Checkbox />
        Hazard category
      </Label>
    );
    expect(
      screen.getByRole("checkbox", { name: "Hazard category" })
    ).toBeTruthy();
  });

  it("is named by a wrapping label with htmlFor and id", () => {
    render(
      <label htmlFor="salary">
        <Checkbox id="salary" />
        Request salary in advance
      </label>
    );
    expect(
      screen.getByRole("checkbox", { name: "Request salary in advance" })
    ).toBeTruthy();
  });

  it("is named by a sibling Label with htmlFor", () => {
    render(
      <div>
        <Checkbox id="sibling" />
        <Label htmlFor="sibling">Marine</Label>
      </div>
    );
    expect(screen.getByRole("checkbox", { name: "Marine" })).toBeTruthy();
  });

  it("lets an explicit aria-label win over the visible label", () => {
    render(
      <Label>
        <Checkbox aria-label="Select Ada Lovelace" />
        Visible text
      </Label>
    );
    expect(
      screen.getByRole("checkbox", { name: "Select Ada Lovelace" })
    ).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Visible text" })).toBeNull();
  });

  it("has no name with neither a label nor an aria-label", () => {
    render(<Checkbox />);
    expect(screen.getByRole("checkbox").getAttribute("aria-label")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: ANY_NAME })).toBeNull();
  });
});
