import { describe, expect, it } from "vitest";
import { gmsCatalogueFixture as catalogue } from "@/test/cap-gms-catalogue.fixture";
import { deskAlert, deskInfo } from "@/test/desk-alert.fixture";
import {
  blockingError,
  buildCreatePayload,
  buildUpdatePayload,
  defaultAlertStatus,
  emptyForm,
  formFromAlert,
} from "./alert-form";

const PATTERN_1 = /Headline/u;
const PATTERN_2 = /category/u;
const PATTERN_3 = /product/u;
const PATTERN_4 = /colour/u;
const ALL_CLEAR_FIRST = /still an All Clear/u;

describe("formFromAlert", () => {
  it("reads the product, colour and sectors back from the saved parameters", () => {
    const { form } = formFromAlert(deskAlert(), catalogue);
    expect(form.product).toBe("Warning");
    expect(form.colour).toBe("orange");
    expect(form.sectors).toEqual(["marine"]);
    expect(form.fields.headline).toBe("Heavy Rainfall Warning");
    expect(form.areas).toHaveLength(1);
  });

  it("saving an untouched draft sends the same content back", () => {
    const alert = deskAlert();
    const { carryOver, form } = formFromAlert(alert, catalogue);
    const body = buildUpdatePayload(form, catalogue, carryOver);
    const [info] = body.info ?? [];
    expect(info?.headline).toBe("Heavy Rainfall Warning");
    expect(info?.severity).toBe("Severe");
    expect(info?.parameters).toEqual(
      expect.arrayContaining([
        { value: "Warning", value_name: "GMS:product" },
        { value: "3; orange; Severe", value_name: "awareness_level" },
        { value: "marine", value_name: "GMS:sectors" },
      ])
    );
    expect(info?.areas?.[0]?.geocodes).toEqual([
      { value: "GD-01", value_name: "ISO3166-2:GD" },
    ]);
    expect(info?.expires).toBe("2026-11-02T12:00:00.000Z");
  });

  it("never sends the message type, sender or references, so an Update keeps its reference", () => {
    const alert = deskAlert({
      msg_type: "Update",
      references: [
        {
          id: "r1",
          identifier: "urn:original",
          sender: "meteorology@gaa.gd",
          sent: "2026-10-31T10:00:00Z",
        },
      ] as never,
    });
    const { carryOver, form } = formFromAlert(alert, catalogue);
    const body = buildUpdatePayload(form, catalogue, carryOver);
    expect(body).not.toHaveProperty("msg_type");
    expect(body).not.toHaveProperty("references");
    expect(body).not.toHaveProperty("sender");
    expect(body).not.toHaveProperty("identifier");
  });

  it("carries over parameters, fields and info blocks the form does not show", () => {
    const alert = deskAlert({
      info: [
        deskInfo({
          audience: "Mariners",
          parameters: [
            ...(deskInfo().parameters ?? []),
            { value: "kept", value_name: "partner:extra" },
            { value: "GMS-BUL", value_name: "GMS:source-bulletin-kind" },
          ],
          response_types: ["Prepare"],
        }),
        deskInfo({ headline: "Second block", id: "i2", language: "fr" }),
      ],
    });
    const { carryOver, form } = formFromAlert(alert, catalogue);
    const body = buildUpdatePayload(form, catalogue, carryOver);
    expect(body.info).toHaveLength(2);
    expect(body.info?.[1]?.headline).toBe("Second block");
    expect(body.info?.[0]?.audience).toBe("Mariners");
    expect(body.info?.[0]?.response_types).toEqual(["Prepare"]);
    expect(body.info?.[0]?.parameters).toEqual(
      expect.arrayContaining([
        { value: "kept", value_name: "partner:extra" },
        { value: "GMS-BUL", value_name: "GMS:source-bulletin-kind" },
      ])
    );
  });

  describe("a text with the All Clear mark", () => {
    const clear = deskInfo({ response_types: ["AllClear", "Prepare"] });
    const opened = (importSource: string | null = null) =>
      formFromAlert(
        deskAlert({
          import_source: importSource,
          info: [clear, { ...clear, id: "i2" }],
        }),
        catalogue
      );
    const saved = (allClear: boolean, importSource: string | null) => {
      const { carryOver, form } = opened(importSource);
      const { info } = buildUpdatePayload(
        { ...form, allClear },
        catalogue,
        carryOver
      );
      return info?.map((block) => block.response_types);
    };

    it.each([null, "partner-feed"])(
      "is not saved before the forecaster says what it is (import source: %s)",
      (importSource) => {
        const { form } = opened(importSource);
        expect(form.allClear).toBeNull();
        expect(blockingError(form, catalogue)).toMatch(ALL_CLEAR_FIRST);
        for (const allClear of [true, false]) {
          expect(blockingError({ ...form, allClear }, catalogue)).toBeNull();
        }
      }
    );

    it.each([null, "partner-feed"])(
      "keeps the mark or loses it as the forecaster says (import source: %s)",
      (importSource) => {
        // The desk writes the first block only: the second still is an All Clear.
        const rest = ["AllClear", "Prepare"];
        expect(saved(true, importSource)).toEqual([rest, rest]);
        expect(saved(false, importSource)).toEqual([["Prepare"], rest]);
      }
    );

    it("is never asked about when the text has no such mark", () => {
      const { form } = formFromAlert(
        deskAlert({
          info: [deskInfo({ response_types: ["Prepare"] }), clear],
        }),
        catalogue
      );
      expect(form.allClear).toBeUndefined();
      expect(emptyForm().allClear).toBeUndefined();
      expect(blockingError(form, catalogue)).toBeNull();
    });
  });
});

describe("a draft that has Advisory", () => {
  const advisory = { value: "Advisory", value_name: "GMS:product" };
  const kept = { value: "kept", value_name: "partner:extra" };

  it("can be saved when a later information block has it too", () => {
    const alert = deskAlert({
      info: [
        deskInfo({ parameters: [advisory] }),
        deskInfo({ id: "i2", language: "fr", parameters: [advisory, kept] }),
      ],
    });
    const { carryOver, form } = formFromAlert(alert, catalogue);
    form.product = "Watch";
    const body = buildUpdatePayload(form, catalogue, carryOver);
    expect(body.info?.[1]?.parameters).toEqual([kept]);
  });

  it("is kept as sent on an imported draft, which saves without choosing", () => {
    const awareness = {
      value: "2; yellow; Moderate",
      value_name: "awareness_level",
    };
    const alert = deskAlert({
      import_source: "partner-feed",
      info: [deskInfo({ parameters: [advisory, awareness, kept] })],
    });
    const { carryOver, form } = formFromAlert(alert, catalogue);
    expect(blockingError(form, catalogue)).toBeNull();
    const body = buildUpdatePayload(form, catalogue, carryOver);
    expect(body.info?.[0]?.parameters).toEqual([advisory, awareness, kept]);
  });

  it("opens with no product and asks for Outlook, Watch or Warning", () => {
    const alert = deskAlert({
      info: [
        deskInfo({
          parameters: [{ value: "Advisory", value_name: "GMS:product" }],
        }),
      ],
    });
    const { form } = formFromAlert(alert, catalogue);
    expect(form.product).toBeNull();
    expect(blockingError(form, catalogue)).toBe(
      "This draft had Advisory, which is no longer offered. Choose the product: Outlook, Watch or Warning. For a green advisory, issue a green GMS alert in the GMS portal."
    );
  });
});

describe("blockingError and buildCreatePayload", () => {
  it("asks for the message, a category, a product and a colour in turn", () => {
    const form = emptyForm();
    expect(blockingError(form, catalogue)).toMatch(PATTERN_1);
    form.fields = {
      ...form.fields,
      description: "d",
      event: "Heavy Rainfall",
      headline: "h",
    };
    expect(blockingError(form, catalogue)).toMatch(PATTERN_2);
    form.categories = ["Met"];
    expect(blockingError(form, catalogue)).toMatch(PATTERN_3);
    form.product = "Warning";
    expect(blockingError(form, catalogue)).toMatch(PATTERN_4);
    form.colour = "yellow";
    expect(blockingError(form, catalogue)).toBeNull();
  });

  it("a new desk alert is always an Alert", () => {
    const form = emptyForm();
    form.product = "Outlook";
    expect(buildCreatePayload(form, catalogue).msg_type).toBe("Alert");
  });

  it("seeds only the sender's identity from CAP settings", () => {
    const form = emptyForm({
      contact: "desk@gaa.gd",
      sender_name: "GMS",
      web: "https://weather.gd",
    } as never);
    expect(form.fields.contact).toBe("desk@gaa.gd");
    expect(form.fields.headline).toBe("");
    expect(form.fields.description).toBe("");
  });
});

describe("default status per environment", () => {
  it("starts new warnings as Exercise on staging only", () => {
    expect(defaultAlertStatus("staging")).toBe("Exercise");
    expect(defaultAlertStatus("production")).toBe("Actual");
    expect(defaultAlertStatus("development")).toBe("Actual");
    expect(defaultAlertStatus(undefined)).toBe("Actual");
    expect(defaultAlertStatus("")).toBe("Actual");
  });

  it("emptyForm keeps Actual unless a status is given", () => {
    expect(emptyForm().fields.status).toBe("Actual");
    expect(emptyForm(null, "Exercise").fields.status).toBe("Exercise");
  });

  it("Actual stays selectable on staging: the payload carries what was chosen", () => {
    const form = emptyForm(null, defaultAlertStatus("staging"));
    form.fields.status = "Actual";
    form.product = "Outlook";
    expect(buildCreatePayload(form, catalogue).status).toBe("Actual");
  });
});
