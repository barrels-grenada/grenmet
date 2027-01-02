import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

/**
 * Bus, Janitor and Stores are still on in GMS Admin until everybody comes here. Until
 * those pages are taken out there, a repair must be made in both places: this compares
 * them. Remove this test with the pages in GMS Admin.
 */
const OPS = resolve(import.meta.dirname);
const GMS_ADMIN = resolve(OPS, "../../gaa-admin/src");

/** Ops, GMS Admin. */
const FOLDERS = [
  ["app/(services)/bus", "app/(admin)/bus"],
  ["app/(services)/janitor", "app/(admin)/janitor"],
  ["app/(services)/stores", "app/(admin)/salesbus"],
  ...[
    "components/bus",
    "components/janitorial",
    "components/salesbus",
    "hooks/salesbus",
    "lib/janitorial",
    "lib/salesbus",
    "lib/transport",
  ].map((folder) => [folder, folder] as const),
] as const;

/** What is different here on purpose. */
const HERE: readonly (readonly [string, string])[] = [
  ['"/salesbus', '"/stores'],
  ["`/salesbus", "`/stores"],
  ["@/app/(admin)/_components/", "@/components/"],
  ["@/app/(admin)/", "@/app/(services)/"],
  ['"@/env"', '"@/lib/env"'],
  ["(admin)/error.tsx", "service-error.tsx"],
  [", { offerPasskey: false }", ""],
];
/** Inline forms on the Operations pages set their own browser form policy. */
const INLINE_FORM_COUNTS: Record<string, number> = {
  "app/(services)/janitor/areas/labels/page.tsx": 1,
  "app/(services)/janitor/areas/page.tsx": 1,
  "components/bus/draft-editor.tsx": 1,
  "components/janitorial/problem-desk.tsx": 1,
};
const FORM_AUTOCOMPLETE = /\s+autoComplete="off"/gu;
const OWN = /(?:^|\/)(?:error|layout)\.tsx$/u;
const SPACES = /\s+/gu;
const IMPORTS = /^import\s[^;]*;/gmu;

/** The formatter breaks lines and orders imports by their (other) address. */
const plain = (text: string) => [
  ...(text.match(IMPORTS) ?? []).map((line) => line.replace(SPACES, "")).sort(),
  text.replace(IMPORTS, "").replace(SPACES, ""),
];

const filesIn = (folder: string) =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.includes(".test."))
        .map((entry) => join(entry.parentPath, entry.name).slice(folder.length))
        .filter((name) => !OWN.test(name))
        .sort()
    : [];

it.each(FOLDERS)("%s is the same as in GMS Admin", (here, there) => {
  const from = join(GMS_ADMIN, there);
  const names = filesIn(from);
  // The pages are gone from GMS Admin: nothing left to compare.
  if (names.length === 0) return;
  expect(filesIn(join(OPS, here))).toEqual(names);
  const different = names.filter((name) => {
    let original = readFileSync(join(from, name), "utf8");
    for (const [a, b] of HERE) original = original.replaceAll(a, b);
    let copy = readFileSync(join(OPS, here, name), "utf8");
    const inline = INLINE_FORM_COUNTS[here + name];
    if (inline) {
      expect([...copy.matchAll(FORM_AUTOCOMPLETE)]).toHaveLength(inline);
      copy = copy.replace(FORM_AUTOCOMPLETE, "");
    }
    return plain(original).join() !== plain(copy).join();
  });
  expect(different).toEqual([]);
});
