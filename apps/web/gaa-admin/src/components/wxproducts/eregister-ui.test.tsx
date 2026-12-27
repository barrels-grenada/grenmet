// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SECTION_0 } from "./eregister-layout";
import { RegisterTable } from "./eregister-ui";

describe("RegisterTable", () => {
  it("lets the keyboard reach and scroll a table that is only read", () => {
    render(<RegisterTable section={SECTION_0} values={{}} />);
    const area = screen.getByRole("region", { name: SECTION_0.title });
    expect(area).toHaveAttribute("tabindex", "0");
  });

  it("adds no stop between the fields of an entry", () => {
    render(
      <RegisterTable
        renderValue={() => <input aria-label="Station" />}
        section={SECTION_0}
        values={{}}
      />
    );
    expect(screen.queryByRole("region")).toBeNull();
  });
});
