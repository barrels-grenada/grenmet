import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NeedsScripts } from "./needs-scripts";

it("tells a person without scripts what the forms need", () => {
  const markup = renderToStaticMarkup(<NeedsScripts />);
  expect(markup).toContain("<noscript>");
  expect(markup).toContain("Forms on this site need JavaScript.");
});
