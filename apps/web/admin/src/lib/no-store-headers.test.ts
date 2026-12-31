import { describe, expect, it } from "vitest";
import { noStoreHeaderRules } from "@/lib/no-store-headers";

describe("noStoreHeaderRules", () => {
  it("marks the invoice and device pages no-store", () => {
    expect(noStoreHeaderRules()).toEqual([
      {
        source: "/invoices/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
      {
        source: "/devices/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ]);
  });
});
