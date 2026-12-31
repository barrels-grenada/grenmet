import { describe, expect, it } from "vitest";
import { hrNavigation } from "@/lib/hr-navigation";

function ids(keys: ReadonlySet<string> | null) {
  return hrNavigation({ keys, orgSlug: "gaa" })
    .flatMap((group) => group.items)
    .map((item) => item.id);
}

describe("hrNavigation leave approvals", () => {
  it("shows the link to a person who holds the approval key", () => {
    const items = hrNavigation({
      keys: new Set(["workflow.instance.action"]),
      orgSlug: "gaa",
    }).flatMap((group) => group.items);
    expect(items.find((item) => item.id === "approvals")?.url).toBe(
      "/gaa/approvals"
    );
  });

  it("hides it from everyone else, and when keys could not be read", () => {
    expect(ids(new Set(["roster.view"]))).not.toContain("approvals");
    expect(ids(null)).not.toContain("approvals");
  });

  it("shows phone punches to whoever reviews them, also without approvals", () => {
    const seen = ids(new Set(["attendance.punches.reject"]));
    expect(seen).toContain("phone-punches");
    expect(seen).not.toContain("approvals");
    expect(ids(new Set(["roster.view"]))).not.toContain("phone-punches");
  });
});

describe("hrNavigation read and sign", () => {
  it("shows everybody their own list, and the follow-up only with a key", () => {
    expect(ids(null)).toContain("my-read-and-sign");
    expect(ids(null)).not.toContain("read-and-sign");
    expect(ids(new Set(["hr.read_sign.read"]))).toContain("read-and-sign");
  });
});
