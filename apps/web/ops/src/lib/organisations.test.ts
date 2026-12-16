import type { MyMembershipPublic } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import { findMembership } from "@/lib/organisations";

function membership(
  slug: string,
  status: "active" | "removed"
): MyMembershipPublic {
  return {
    membership_id: `m-${slug}`,
    role: "member",
    status,
    joined_at: "2026-12-01T00:00:00Z",
    organisation: {
      id: `o-${slug}`,
      slug,
      name: slug.toUpperCase(),
      kind: "company",
      status: "active",
    },
  } as unknown as MyMembershipPublic;
}

describe("findMembership", () => {
  it("matches an active membership by slug, ignoring case", () => {
    const list = [membership("gaa", "active")];
    expect(findMembership(list, "GAA")?.organisation.id).toBe("o-gaa");
  });

  it("never matches an organisation the person has left or does not belong to", () => {
    const list = [membership("gaa", "removed")];
    expect(findMembership(list, "gaa")).toBeNull();
    expect(findMembership(list, "other")).toBeNull();
  });
});
