import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AirportWindows } from "@/components/airport-windows";
import { NewsDate } from "@/components/news-list";
import { NoticeList } from "@/components/notice-list";
import { PositionList } from "@/components/position-list";
import { ProjectStatus } from "@/components/project-status";

const contactEmail = "office@example.test";

const tender = {
  slug: "example-tender",
  title: "Example tender",
  summary: "An example.",
  kind: "tender" as const,
  reference: "EX/1",
  opens: "2030-03-01",
  closes: "2030-03-20",
  closesTime: "15:00",
  document: "/documents/example.pdf",
  content: "",
  body: "",
};

describe("NoticeList", () => {
  it("says plainly when there is nothing, and where to ask", () => {
    const html = renderToStaticMarkup(
      createElement(NoticeList, { contactEmail, notices: [] })
    );
    expect(html).toContain("There are no tenders or notices on this website");
    expect(html).toContain(`mailto:${contactEmail}`);
  });

  it("shows the dates, the time, the reference and the document", () => {
    const html = renderToStaticMarkup(
      createElement(NoticeList, { contactEmail, notices: [tender] })
    );
    expect(html).toContain('dateTime="2030-03-01"');
    expect(html).toContain("20 March 2030");
    expect(html).toContain("15:00");
    expect(html).toContain("EX/1");
    expect(html).toContain('href="/documents/example.pdf"');
  });

  it("leaves the open or closed status out of the built page", () => {
    const html = renderToStaticMarkup(
      createElement(NoticeList, { contactEmail, notices: [tender] })
    );
    expect(html).not.toContain(">Open<");
    expect(html).not.toContain(">Closed<");
  });
});

describe("PositionList", () => {
  const position = { title: "Officer", airport: "Airport", areas: ["Safety"] };

  it("shows each position with its last day, first to close first", () => {
    const html = renderToStaticMarkup(
      createElement(PositionList, {
        positions: [
          { ...position, title: "Later", closes: "2030-04-20" },
          { ...position, title: "Sooner", closes: "2030-03-20" },
        ],
      })
    );
    expect(html).toContain("20 March 2030");
    expect(html.indexOf("Sooner")).toBeLessThan(html.indexOf("Later"));
  });

  it("says plainly when there is none", () => {
    expect(
      renderToStaticMarkup(createElement(PositionList, { positions: [] }))
    ).toContain("There are no positions on this website");
  });
});

describe("NewsDate", () => {
  it("shows the date, or says that it is not confirmed", () => {
    expect(
      renderToStaticMarkup(createElement(NewsDate, { date: "2025-02-14" }))
    ).toContain("14 February 2025");
    expect(renderToStaticMarkup(createElement(NewsDate, {}))).toBe(
      "Date not confirmed"
    );
  });
});

describe("labels", () => {
  it("names a project's status in words", () => {
    expect(
      renderToStaticMarkup(
        createElement(ProjectStatus, { status: "long-term" })
      )
    ).toContain("Long-term plan");
    expect(
      renderToStaticMarkup(
        createElement(ProjectStatus, { status: "planned", year: 2025 })
      )
    ).toContain("Planned in 2025");
  });
});

describe("AirportWindows", () => {
  const airport = {
    slug: "one",
    name: "First Airport",
    iata: "ONE",
    icao: "TONE",
    focus: "50% 50%",
    image: "/images/one.webp",
    imageAlt: "The first airport",
    years: "Since 1984",
    short: "The first one.",
  };

  it("opens the first airport and keeps the others closed", () => {
    const html = renderToStaticMarkup(
      createElement(AirportWindows, {
        airports: [
          airport,
          { ...airport, slug: "two", name: "Second Airport", iata: undefined },
        ],
      })
    );
    expect(html).toContain('aria-expanded="true" aria-label="ONE, First');
    expect(html).toContain('aria-expanded="false" aria-label="TONE, Second');
    expect(html.match(/hidden=""/gu)).toHaveLength(1);
  });
});
