import { describe, expect, it } from "vitest";
import { parseAccessForm } from "@/lib/staff-access-form";
import { roleTitle, staffAccess, staffGrants } from "@/lib/staff-access-model";

const role = (id: string, name: string) => ({ id, name, description: name });
const ROLES = [
  role("r-staff", "staff"),
  role("r-rec", "hr-recorder"),
  role("r-man", "department-manager"),
  role("r-con", "console-admin"),
  role("r-odd", "something-new"),
] as never;
const held = (id: string, roleId: string, organisation = "org-1") => ({
  id,
  organisation_id: organisation,
  role_id: roleId,
  scope: "ALL",
});

const offered = (access: ReturnType<typeof staffAccess>) =>
  access.areas.flatMap((area) => area.roles.map((item) => item.roleId));

describe("staffAccess", () => {
  it("never offers or ends a console role, nor ends the staff role", () => {
    const access = staffAccess(
      ROLES,
      [held("a-1", "r-staff"), held("a-2", "r-con")] as never,
      "org-1",
      new Map()
    );
    expect(offered(access)).not.toContain("r-con");
    expect(access.held.map((item) => item.fixed).sort()).toEqual([
      "Change in Barrels Admin",
      "Comes with employment",
    ]);
  });

  it("leaves out what another organisation gave", () => {
    const access = staffAccess(
      ROLES,
      [held("a-1", "r-rec", "org-2")] as never,
      "org-1",
      new Map()
    );
    expect(access.held).toEqual([]);
    expect(offered(access)).toContain("r-rec");
  });

  it("does not offer a held role again and keeps an unknown one under Other", () => {
    const access = staffAccess(
      ROLES,
      [held("a-1", "r-rec")] as never,
      "org-1",
      new Map()
    );
    expect(offered(access)).not.toContain("r-rec");
    expect(access.areas.at(-1)).toMatchObject({
      title: "Other",
      roles: [{ roleId: "r-odd" }],
    });
  });

  it("names roles in words", () => {
    expect(roleTitle("staff-tickets-it")).toBe("Staff tickets IT");
    expect(roleTitle("eregister-observer")).toBe("eRegister observer");
  });
});

describe("parseAccessForm", () => {
  const form = (entries: [string, string][]) => {
    const data = new FormData();
    for (const [name, value] of entries) data.append(name, value);
    return data;
  };

  it("ends a dated role at the end of that day in Grenada", () => {
    expect(
      parseAccessForm(
        form([
          ["give", "r-1"],
          ["scope:r-1", "ALL"],
          ["until:r-1", "2027-03-31"],
          ["give", "r-2"],
          ["take", "a-1"],
        ])
      )
    ).toEqual({
      give: [
        { roleId: "r-1", scope: "ALL", until: "2027-04-01T03:59:59.000Z" },
        { roleId: "r-2", scope: "SELF", until: null },
      ],
      grant: [],
      take: ["a-1"],
      ungrant: [],
    });
  });

  it.each([
    ["scope:r-1", "EVERYWHERE"],
    ["until:r-1", "soon"],
    ["until:r-1", "2027-13-40"],
  ])("refuses %s = %s", (name, value) => {
    expect(
      parseAccessForm(
        form([
          ["give", "r-1"],
          [name, value],
        ])
      )
    ).toBeNull();
  });
});

describe("staffGrants", () => {
  it("lets a role that is no longer in the catalogue be ended", () => {
    const access = staffGrants(
      [{ role_key: "locked", grantable: false, product: "passes" }] as never,
      [
        { id: "g-old", role_key: "retired" },
        { id: "g-locked", role_key: "locked" },
      ] as never
    );
    expect(access.held.map((item) => [item.assignmentId, item.fixed])).toEqual([
      ["g-old", null],
      ["g-locked", "You cannot change this one"],
    ]);
  });
});
