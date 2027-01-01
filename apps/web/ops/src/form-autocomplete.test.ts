import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Bus and Stores use closed DialogContent. Set driver and cancel run also
// render their forms only while open. Janitor's save form is in its dialog.
const DIALOG_FORMS: Record<string, number> = {
  "components/bus/draft-editor.tsx": 1,
  "components/bus/routes-manager.tsx": 1,
  "components/bus/run-actions.tsx": 1,
  "components/bus/set-driver.tsx": 1,
  "components/bus/start-draft-button.tsx": 1,
  "components/bus/stops-manager.tsx": 1,
  "components/bus/trip-dialog.tsx": 1,
  "components/janitorial/save-dialog.tsx": 1,
  "components/salesbus/inventory/StockDialogs.tsx": 3,
  "components/salesbus/settlements/ActionDialogs.tsx": 3,
};

it("sets autocomplete off on forms present at page load", () => {
  const root = import.meta.dirname;
  const missing: Record<string, number> = {};
  for (const file of readdirSync(root, { encoding: "utf8", recursive: true })) {
    if (!file.endsWith(".tsx") || file.includes(".test.")) continue;
    const source = readFileSync(join(root, file), "utf8");
    const forms = source.matchAll(/<form\b(?:=>|[^>])*>/gu);
    const count = [...forms].filter(
      ([tag]) => !tag.includes('autoComplete="off"')
    ).length;
    if (count) missing[file] = count;
  }
  expect(missing).toEqual(DIALOG_FORMS);
});
