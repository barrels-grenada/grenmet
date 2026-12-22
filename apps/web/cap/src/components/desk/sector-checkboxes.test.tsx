import { SECTORS } from "@barrelsgd/gms/sectors";
import { within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SectorCheckboxes } from "./sector-checkboxes";

it("names every sector checkbox before hydration", () => {
  // A client render runs Base UI's label association effect before we can check.
  const html = renderToStaticMarkup(
    <SectorCheckboxes onChange={vi.fn()} value={[]} />
  );
  const container = document.createElement("div");
  container.append(document.createRange().createContextualFragment(html));
  const controls = within(container).getAllByRole("checkbox");
  expect(controls).toHaveLength(SECTORS.length);
  for (const [index, sector] of SECTORS.entries()) {
    expect(controls[index]).toHaveAccessibleName(sector.label);
  }
});
