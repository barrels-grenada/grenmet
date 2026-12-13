import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SearchView } from "@/components/SearchView";
import type { DocPage } from "@/lib/page-search";

const pages: DocPage[] = [
  {
    description: "What to do before a storm",
    path: "/hurricane-plan",
    title: "Hurricane plan",
  },
  {
    description: "Vehicles that cross the airside",
    path: "/appendix/mbia-vehicles",
    title: "Vehicles at MBIA",
  },
];

function render(query: string): string {
  return renderToStaticMarkup(<SearchView pages={pages} query={query} />);
}

describe("docs search results", () => {
  it("asks for a word when there is no query", () => {
    const html = render("");
    expect(html).toContain("Type a word, such as “documentation”");
    expect(html).not.toContain("No pages match");
  });

  it("links each matching page to its public path", () => {
    const html = render("hurricane");
    expect(html).toContain('href="/hurricane-plan"');
    expect(html).toContain("Hurricane plan");
    expect(html).not.toContain("Vehicles at MBIA");
  });

  it("says plainly when no page matches, and links the documentation home", () => {
    const html = render("zzqxnothing");
    expect(html).toContain('role="status"');
    expect(html).toContain("No pages match “zzqxnothing”.");
    expect(html).toContain('href="/"');
  });

  it("keeps the query in the search box", () => {
    expect(render("vehicles")).toContain('value="vehicles"');
  });

  it("limits the search box and the query it accepts to 200 characters", () => {
    const html = render("a".repeat(300));
    expect(html.toLowerCase()).toContain('maxlength="200"');
    expect(html).toContain(`value="${"a".repeat(200)}"`);
    expect(html).not.toContain("a".repeat(201));
  });
});
