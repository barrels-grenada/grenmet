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
    expect(items.find((item) => item.id === "leave-approvals")?.url).toBe(
      "/gaa/leave/approvals"
    );
  });

  it("hides it from everyone else, and when keys could not be read", () => {
    expect(ids(new Set(["roster.view"]))).not.toContain("leave-approvals");
    expect(ids(null)).not.toContain("leave-approvals");
  });
});

describe("hrNavigation notices", () => {
  it("shows the link only to a person who holds the send key", () => {
    expect(ids(new Set(["notifications.notice.send"]))).toContain("notices");
    expect(ids(new Set(["notifications.manage"]))).not.toContain("notices");
    expect(ids(null)).not.toContain("notices");
  });
});
