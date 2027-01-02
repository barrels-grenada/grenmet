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

function sources() {
  const root = import.meta.dirname;
  return readdirSync(root, { encoding: "utf8", recursive: true })
    .filter((file) => file.endsWith(".tsx") && !file.includes(".test."))
    .map((file) => [file, readFileSync(join(root, file), "utf8")] as const);
}

it("sets autocomplete off on forms present at page load", () => {
  const missing: Record<string, number> = {};
  for (const [file, source] of sources()) {
    const forms = source.matchAll(/<form\b(?:=>|[^>])*>/gu);
    const count = [...forms].filter(
      ([tag]) => !tag.includes('autoComplete="off"')
    ).length;
    if (count) missing[file] = count;
  }
  expect(missing).toEqual(DIALOG_FORMS);
});

it("keeps Ops field autocomplete off where a field supplies its own setting", () => {
  const overrides: string[] = [];
  for (const [file, source] of sources()) {
    if (file === "components/users/code-form.tsx") continue;
    for (const [setting] of source.matchAll(
      /\bautocomplete\s*=\s*(?:"[^"]*"|'[^']*'|\{[^}]*\})/giu
    )) {
      if (setting !== 'autoComplete="off"')
        overrides.push(`${file} ${setting}`);
    }
  }
  expect(overrides).toEqual([]);
});
