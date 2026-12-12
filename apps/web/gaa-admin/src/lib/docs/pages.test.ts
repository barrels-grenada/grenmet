import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { docsHref, docsPageHref, docsPages, findDocsPage } from "./pages";

const contentDir = path.resolve(import.meta.dirname, "../../content/docs");

const MDX_EXTENSION = /\.mdx$/u;

function slugsOnDisk(dir = contentDir, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? slugsOnDisk(path.join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name.replace(MDX_EXTENSION, "")}`]
  );
}

describe("staff documentation pages", () => {
  it("compiles every content file, so every former page can be opened", () => {
    expect(docsPages.map((page) => page.path).sort()).toEqual(
      slugsOnDisk().sort()
    );
    expect(docsPages).toHaveLength(39);
  });

  it("finds the landing page and a nested page", () => {
    expect(findDocsPage()?.path).toBe("index");
    expect(findDocsPage(["pre-season", "general"])?.title).toBeTruthy();
    expect(findDocsPage(["no-such-page"])).toBeUndefined();
  });

  it("keeps the hurricane plan and the staff guide", () => {
    for (const slug of [
      "hurricane-plan",
      "quickstart",
      "appendix/emergency-personnel",
    ]) {
      expect(findDocsPage(slug.split("/"))).toBeDefined();
    }
  });

  it("moves internal links under /docs and leaves other links alone", () => {
    expect(docsHref("/quickstart")).toBe("/docs/quickstart");
    expect(docsHref("/")).toBe("/docs");
    expect(docsHref("/docs/quickstart")).toBe("/docs/quickstart");
    expect(docsHref("https://example.com/a")).toBe("https://example.com/a");
    expect(docsHref("#top")).toBe("#top");
    expect(docsPageHref("index")).toBe("/docs");
    expect(docsPageHref("pre-season/general")).toBe("/docs/pre-season/general");
  });
});

describe("Worker safety", () => {
  it("ships plain modules: no eval or new Function in the docs code", () => {
    const modules = path.resolve(
      import.meta.dirname,
      "../../../.content-collections/docs-modules"
    );
    const files = readdirSync(modules).filter((name) => name.endsWith(".js"));
    // index.js plus one module per page.
    expect(files).toHaveLength(docsPages.length + 1);
    const risky = ["new Function", "eval(", "Function("];
    for (const file of files) {
      const source = readFileSync(path.join(modules, file), "utf8");
      for (const token of risky) {
        expect(source, `${file} contains ${token}`).not.toContain(token);
      }
    }
    const component = readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../components/docs/docs-mdx-content.tsx"
      ),
      "utf8"
    );
    expect(component).not.toContain("@content-collections/mdx/react");
    expect(component).not.toContain("new Function");
  });
});
