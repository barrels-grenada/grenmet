import { describe, expect, it } from "vitest";
import {
  exportFileName,
  isExpectedFile,
  limitMessage,
  retryInWords,
} from "./personal-export";

const NOW = new Date("2026-12-23T12:00:00Z");

describe("exportFileName", () => {
  it("takes the name the API gives in Content-Disposition", () => {
    expect(
      exportFileName('attachment; filename="barrels-your-data.html"', "html")
    ).toBe("barrels-your-data.html");
  });

  it("falls back to a plain name with the right extension when the header is missing", () => {
    expect(exportFileName(null, "json")).toBe("barrels-your-data.json");
    expect(exportFileName("inline", "html")).toBe("barrels-your-data.html");
  });
});

describe("retryInWords", () => {
  it("says the hours in words when Retry-After is in seconds", () => {
    expect(retryInWords("10800", NOW)).toBe("in about 3 hours");
  });

  it("says one hour and one minute in words", () => {
    expect(retryInWords("3600", NOW)).toBe("in about an hour");
    expect(retryInWords("45", NOW)).toBe("in about a minute");
  });

  it("reads an HTTP date the same way", () => {
    expect(retryInWords("Wed, 23 Dec 2026 15:00:00 GMT", NOW)).toBe(
      "in about 3 hours"
    );
  });

  it("falls back to a day when the header is missing or unreadable", () => {
    expect(retryInWords(null, NOW)).toBe("in about a day");
    expect(retryInWords("soon", NOW)).toBe("in about a day");
  });
});

describe("limitMessage", () => {
  it("gives both limits and the retry time", () => {
    expect(limitMessage("10800", NOW)).toBe(
      "You can make 20 requests an hour and five downloads a day. The next one is possible in about 3 hours."
    );
  });
});

describe("isExpectedFile", () => {
  const ATTACHMENT = 'attachment; filename="barrels-your-data.json"';

  it("accepts the type asked for, sent as an attachment", () => {
    expect(
      isExpectedFile("json", "application/json; charset=utf-8", ATTACHMENT)
    ).toBe(true);
    expect(
      isExpectedFile(
        "html",
        "text/html; charset=utf-8",
        'attachment; filename="x.html"'
      )
    ).toBe(true);
  });

  it("refuses a page of HTML where the JSON file was asked for", () => {
    expect(isExpectedFile("json", "text/html; charset=utf-8", ATTACHMENT)).toBe(
      false
    );
  });

  it("refuses an answer that is not an attachment, or has no type", () => {
    expect(isExpectedFile("json", "application/json", "inline")).toBe(false);
    expect(isExpectedFile("json", "application/json", null)).toBe(false);
    expect(isExpectedFile("json", null, ATTACHMENT)).toBe(false);
  });
});
