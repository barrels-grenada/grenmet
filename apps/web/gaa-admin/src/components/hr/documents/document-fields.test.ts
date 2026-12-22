import { describe, expect, it } from "vitest";
import { documentError } from "@/components/hr/documents/document-fields";
import { HR_DOCUMENT_TOO_LARGE_MESSAGE } from "@/lib/hr-document-limits";

const GENERIC = "Unable to save the document.";

describe("documentError", () => {
  it("names the real limit for a 413 from the proxy, the edge or the API", () => {
    // The API client throws an error carrying the HTTP status; the body of a
    // 413 from Cloudflare or a route is not JSON, so only the status is known.
    expect(
      documentError(
        Object.assign(new Error("Request failed"), {
          status: 413,
          data: "<html>Request Entity Too Large</html>",
        })
      )
    ).toBe(HR_DOCUMENT_TOO_LARGE_MESSAGE);
    expect(HR_DOCUMENT_TOO_LARGE_MESSAGE).toContain("25 MB");
  });

  it("passes on the API's reason, including its own size message", () => {
    expect(
      documentError({
        status: 400,
        data: { detail: "A document may be at most 25 MB" },
      })
    ).toBe("A document may be at most 25 MB");
    expect(documentError({ detail: "Document type not allowed" })).toBe(
      "Document type not allowed"
    );
  });

  it("falls back to a general message for anything else", () => {
    expect(documentError(new Error("boom"))).toContain(GENERIC);
    expect(documentError({ status: 500, data: "oops" })).toContain(GENERIC);
    expect(documentError(undefined)).toContain(GENERIC);
  });
});
