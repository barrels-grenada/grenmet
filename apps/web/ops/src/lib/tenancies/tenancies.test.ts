import { describe, expect, it } from "vitest";
import {
  changeUnitSchema,
  checkConfirmSchema,
  checkSaveSchema,
  contactsSchema,
  documentSchema,
  draftSchema,
  itemSchema,
  listSchema,
  newUnitSchema,
} from "@/lib/tenancies/inputs";
import { TENANCY_PAGE, tenancyFormPage } from "@/lib/tenancies/pages";
import { insuredUntil, overdue } from "@/lib/tenancies/words";
import { typedField } from "@/lib/typed-fields";

const ID = "00000000-0000-4000-8000-0000000000aa";
const said = (result: { error?: { issues: { message: string }[] } }) =>
  result.error?.issues[0]?.message;

describe("the addresses", () => {
  it("leads each form back to its page", () => {
    expect(tenancyFormPage("gaa", "tenancies/register/unit-edit")).toBe(
      "/gaa/tenancies/units"
    );
    expect(tenancyFormPage("gaa", `tenancies/${ID}/check-save`)).toBe(
      `/gaa/tenancies/${ID}/check`
    );
    expect(tenancyFormPage("gaa", `tenancies/${ID}/item`)).toBe(
      `/gaa/tenancies/${ID}`
    );
    for (const other of ["constructor", "tenancies/register/constructor"]) {
      expect(tenancyFormPage("gaa", other)).toBeNull();
    }
  });

  it("shows an outcome on every page with a form", () => {
    for (const page of ["", "/units", `/companies/${ID}`, `/${ID}/check`]) {
      expect(TENANCY_PAGE.test(`/gaa/tenancies${page}`)).toBe(true);
    }
  });
});

describe("the forms", () => {
  const unit = {
    code: "K1",
    in_use: "on",
    kind: "shop",
    name: "Kiosk",
    place: "Hall",
    record: ID,
    "shown.code": "K1",
    "shown.in_use": "on",
    "shown.kind": "shop",
    "shown.name": "Kiosk",
    "shown.place": "Hall",
    "shown.site": "Main",
    "shown.size_m2": "12.5",
    site: "Main",
    size_m2: "12.5",
  };

  it("takes a new unit without a size", () => {
    expect(newUnitSchema.parse({ ...unit, size_m2: "" })).toEqual({
      code: "K1",
      kind: "shop",
      name: "Kiosk",
      place: "Hall",
      site: "Main",
      size_m2: null,
    });
  });

  it("sends only what was changed on a unit", () => {
    const { in_use, ...off } = unit;
    expect(changeUnitSchema.parse({ ...off, name: "Shop" })).toEqual({
      changes: { in_use: false, name: "Shop" },
      record: ID,
      seen: { in_use: true, name: "Kiosk" },
    });
    expect(said(changeUnitSchema.safeParse(unit))).toBe(
      "Nothing was changed yet."
    );
  });

  it.each(["0", "0.00"])("requires a positive size instead of %s", (size) => {
    for (const schema of [newUnitSchema, changeUnitSchema]) {
      const refused = schema.safeParse({ ...unit, size_m2: size });
      expect(refused.error?.issues[0]).toMatchObject({
        message:
          "Enter a size greater than zero in square metres, or leave it blank.",
        path: ["size_m2"],
      });
    }
    expect(changeUnitSchema.parse({ ...unit, size_m2: "" })).toMatchObject({
      changes: { size_m2: null },
      seen: { size_m2: 12.5 },
    });
  });

  it("takes an emptied person off, and refuses half a person", () => {
    const form = {
      "email.0": "",
      "email.1": "pat@example.com",
      "name.0": " ",
      "name.1": "Pat One",
      "phone.0": "",
      "phone.1": "",
      record: ID,
      revision: "3",
      "role.0": "",
      "role.1": "Manager",
    };
    expect(contactsSchema.parse(form)).toEqual({
      contacts: [
        {
          email: "pat@example.com",
          name: "Pat One",
          phone: null,
          role: "Manager",
        },
      ],
      record: ID,
      revision: 3,
    });
    expect(said(contactsSchema.safeParse({ ...form, "phone.0": "1" }))).toBe(
      "Give each contact a name"
    );
  });

  it("keeps the order of the list in a check with more than ten items", () => {
    const rows = Array.from({ length: 12 }, (_, row) => row);
    const form = Object.fromEntries(
      rows.reverse().flatMap((row) => [
        [`area.${row}`, "Hall"],
        [`condition.${row}`, "Good"],
        [`item.${row}`, `Item ${row}`],
        [`note.${row}`, ""],
      ])
    );
    const check = { ...form, check_id: ID, revision: "0" };
    const read = checkSaveSchema.parse(check);
    expect(read.revision).toBe(0);
    expect(read.lines.map(({ item }) => item)).toEqual(
      rows.reverse().map((row) => `Item ${row}`)
    );
    expect(
      said(checkSaveSchema.safeParse({ ...check, "condition.3": "" }))
    ).toBe("Record the condition of every item");
  });

  it("gives a refused condition back under the name of its item", () => {
    const form = {
      "area.11": "Hall",
      "condition.11": "Good",
      "item.11": "Door",
    };
    expect(typedField("condition.11", form)).toBe("Condition of Hall, Door");
    expect(typedField("name.0", { "name.0": "Pat" })).toBe("Name 1");
  });

  it("reads a list line by line and names the line that is wrong", () => {
    expect(
      listSchema.parse({ lines: "Hall: Door\n\n Hall : Lock: top ", name: "A" })
    ).toEqual({
      lines: [
        { area: "Hall", item: "Door" },
        { area: "Hall", item: "Lock: top" },
      ],
      name: "A",
    });
    expect(
      said(listSchema.safeParse({ lines: "Hall: Door\nWindow", name: "A" }))
    ).toContain("Window");
    // The same item may stand in two areas, but only once in each.
    const twice = (lines: string) =>
      said(listSchema.safeParse({ lines, name: "A" }));
    expect(twice("Hall: Door\nOffice: Door")).toBeUndefined();
    expect(twice("Hall: Door\nHall : Door")).toBe(
      "Write each item once in its area. This one is there twice: Hall : Door"
    );
  });

  it("takes the names of two different people for a check", () => {
    const names = { officer: "Fay Example", representative: "Pat One" };
    const form = { ...names, check_id: ID, revision: "2" };
    expect(checkConfirmSchema.safeParse(form).success).toBe(true);
    expect(
      said(
        checkConfirmSchema.safeParse({
          ...form,
          representative: " fay example",
        })
      )
    ).toBe("Give the names of two different people");
  });

  it("says what is missing before FastAPI is asked", () => {
    const document = { expiry_date: "", kind: "insurance", photo_ids: ID };
    expect(said(documentSchema.safeParse(document))).toBe(
      "Give the last day of the insurance"
    );
    expect(said(documentSchema.safeParse({ ...document, photo_ids: "" }))).toBe(
      "Add a photo of the document first"
    );
    const item = {
      description: "Front door",
      issued_to: "Pat One",
      kind: "key",
      number: "",
      quantity: "1",
    };
    expect(said(itemSchema.safeParse(item))).toBe("A key needs its number");
    const many = { ...item, number: "K-1", quantity: "2" };
    expect(said(itemSchema.safeParse(many))).toBe(
      "Hand out numbered items one at a time"
    );
    const dates = { end_date: "2027-01-01", start_date: "2027-01-01" };
    expect(
      said(
        draftSchema.safeParse({
          ...dates,
          notice_days: "0",
          tenant_id: ID,
          unit_id: ID,
        })
      )
    ).toBe("The end date must follow the start date");
  });
});

describe("what a tenancy shows", () => {
  it("counts the newest insurance that was not withdrawn", () => {
    const one = (expiry_date: string, withdrawn_at: string | null = null) => ({
      expiry_date,
      file_id: ID,
      id: ID,
      kind: "insurance" as const,
      tenancy_id: ID,
      withdrawn_at,
      withdrawn_reason: null,
    });
    const late = one("2028-01-01", "2026-12-24T12:00:00Z");
    expect(insuredUntil([one("2026-01-01"), one("2027-01-01"), late])).toBe(
      "2027-01-01"
    );
    expect(insuredUntil([late])).toBeNull();
  });

  it("is overdue on its end date, which is the first free day", () => {
    const lease = {
      end_date: "2026-12-24",
      end_reason: null,
      ended_on: null,
      id: ID,
      start_date: "2026-01-01",
      status: "active" as const,
      tenant_id: ID,
      unit_id: ID,
    };
    expect(overdue(lease, "2026-12-23")).toBe(false);
    expect(overdue(lease, "2026-12-24")).toBe(true);
    expect(overdue({ ...lease, status: "ended" }, "2026-12-24")).toBe(false);
  });
});
