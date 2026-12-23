// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = path.join(import.meta.dirname, "..");
const NEXT_LINK_OR_END = /<Link\b|<\/Link>/u;

/** Every `<Link>` in the app that leads to a member page, with the file it is in. */
function memberLinks() {
  return readdirSync(SOURCE, { encoding: "utf8", recursive: true })
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
    .flatMap((file) =>
      readFileSync(path.join(SOURCE, file), "utf8")
        .split(NEXT_LINK_OR_END)
        .filter((link) => link.includes("/people/"))
        .map((link) => ({ file, link }))
    );
}

// Next.js reads a page ahead when a link to it comes into view, and the title of a
// member page asks the API for the member. Scrolling a long list would then use up the
// number of member pages one person can open in a minute.
describe("links to a member page", () => {
  it("are never read ahead", () => {
    const links = memberLinks();
    expect(links).not.toHaveLength(0);
    expect(
      links
        .filter(({ link }) => !link.includes("prefetch={false}"))
        .map(({ file }) => file)
    ).toEqual([]);
  });
});
