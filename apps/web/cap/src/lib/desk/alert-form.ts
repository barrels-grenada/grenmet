import type {
  CapAlertCreate,
  CapAlertPublic,
  CapAlertUpdate,
  CapAreaCreate,
  CapAreaPublic,
  CapCategory,
  CapCertainty,
  CapInfoCreate,
  CapInfoPublic,
  CapNameValue,
  CapScope,
  CapSettingsPublic,
  CapSeverity,
  CapStatus,
  CapUrgency,
  GmsColour,
} from "@barrelsgd/api-client";
import type { SectorKey } from "@barrelsgd/gms/sectors";
import { parseSectors } from "@barrelsgd/gms/sectors";
import { partLevel } from "@barrelsgd/gms/warning-parts";
import type { GmsCatalogue, GmsProduct } from "./cap/cap-levels";
import {
  AWARENESS_PARAMETER,
  levelParameters,
  needsColour,
  PRODUCT_PARAMETER,
  SECTORS_PARAMETER,
  sectorParameters,
} from "./cap/cap-levels";
import { grenadaInputNow, grenadaInputToIso } from "./dissemination";

/**
 * The desk editor's form, and the conversions between it and the API. Pure:
 * every rule that decides whether a warning may be published lives in FastAPI;
 * this only shapes what the forecaster typed into `CapAlertCreate` or
 * `CapAlertUpdate`, and back again when a saved draft is edited.
 */
export interface AlertFields {
  certainty: CapCertainty;
  contact: string;
  description: string;
  effective: string;
  event: string;
  expires: string;
  headline: string;
  instruction: string;
  language: string;
  note: string;
  onset: string;
  scope: CapScope;
  senderName: string;
  severity: CapSeverity;
  status: CapStatus;
  urgency: CapUrgency;
  web: string;
}

export interface AlertFormState {
  /**
   * Only for a saved text with the All Clear mark: does the text still say that the
   * danger is over? Null until the forecaster answers, at every edit, because every
   * edit can change what the text says; a yes is taken back when the words or the
   * level change.
   */
  allClear?: boolean | null;
  areas: CapAreaCreate[];
  categories: CapCategory[];
  colour: GmsColour | null;
  fields: AlertFields;
  /** An imported draft's retired product, sent back as it came until one is chosen. */
  importedLevel?: CapNameValue[];
  product: GmsProduct | null;
  /** The saved draft had Advisory, which is why no product is chosen. */
  retiredProduct?: boolean;
  sectors: SectorKey[];
  /** Source bulletin parameters to save (empty: none linked). */
  sourceParameters: CapNameValue[];
}

/** What an edit carries over untouched: everything the form does not show. */
export interface EditCarryOver {
  /** Fields of the first info block the form does not show. */
  infoExtras: Pick<
    CapInfoCreate,
    "audience" | "event_codes" | "resources" | "response_types"
  >;
  /** Info blocks after the first; the desk edits the first only. */
  otherInfo: CapInfoCreate[];
  /** Parameters of the first info block the form does not manage. */
  otherParameters: CapNameValue[];
  /** A retired product was dropped from a later block. */
  removedFromOtherInfo?: boolean;
}

const SOURCE_PARAMETERS = new Set([
  "GMS:source-bulletin-kind",
  "GMS:source-bulletin-id",
  "GMS:source-bulletin-revision",
]);
const MANAGED_PARAMETERS = new Set([
  PRODUCT_PARAMETER,
  AWARENESS_PARAMETER,
  SECTORS_PARAMETER,
  ...SOURCE_PARAMETERS,
]);
/** The offered products. A draft saved with a retired one opens with none chosen. */
const PRODUCTS: readonly GmsProduct[] = ["Outlook", "Watch", "Warning"];

/**
 * The status a new warning starts with. Staging is for rehearsal, so a new
 * warning there starts as Exercise (the public feeds label it a drill and no
 * email, push or webhook goes out); anywhere else it starts as Actual. The
 * forecaster can pick and save Actual on staging, but the API does not publish
 * it there. The
 * environment name is the deployment's own (`NEXT_PUBLIC_SENTRY_ENVIRONMENT`),
 * never a host check.
 */
export function defaultAlertStatus(environment: string | undefined): CapStatus {
  return environment === "staging" ? "Exercise" : "Actual";
}

export const DEFAULT_FIELDS: AlertFields = {
  certainty: "Unknown",
  contact: "meteorology@gaa.gd; 1-473-444-4142",
  description: "",
  effective: "",
  event: "",
  expires: "",
  headline: "",
  instruction: "",
  language: "en",
  note: "",
  onset: "",
  scope: "Public",
  senderName: "Grenada Meteorological Service",
  severity: "Unknown",
  status: "Actual",
  urgency: "Unknown",
  web: "",
};

/**
 * A new alert. Only the sender's identity is seeded (from CAP settings); no
 * hazard content is ever prefilled.
 */
export function emptyForm(
  settings?: CapSettingsPublic | null,
  status: CapStatus = DEFAULT_FIELDS.status
): AlertFormState {
  return {
    areas: [],
    categories: [],
    colour: null,
    fields: {
      ...DEFAULT_FIELDS,
      contact: settings?.contact || DEFAULT_FIELDS.contact,
      senderName: settings?.sender_name || DEFAULT_FIELDS.senderName,
      status,
      web: settings?.web ?? DEFAULT_FIELDS.web,
    },
    product: null,
    sectors: [],
    sourceParameters: [],
  };
}

/**
 * A saved instant as the value of a time field. The fields hold Grenada time on
 * every computer: a warning must not end at another hour because the computer
 * is set to another zone.
 */
function grenadaInput(iso: string | null | undefined): string {
  const date = new Date(iso ?? Number.NaN);
  return Number.isNaN(date.getTime()) ? "" : grenadaInputNow(date);
}

function parameterValue(
  parameters: readonly CapNameValue[],
  name: string
): string | undefined {
  return parameters.find((item) => item.value_name === name)?.value;
}

/** "Moderate; orange; Severe" (awareness_level) to "orange". */
function colourFromAwareness(
  catalogue: GmsCatalogue,
  value: string | undefined
): GmsColour | null {
  const key = value?.split(";")[1]?.trim();
  const rule = catalogue.colours.find((item) => item.key === key);
  return rule ? (rule.key as GmsColour) : null;
}

export function areaToCreate(area: CapAreaPublic): CapAreaCreate {
  return {
    altitude: area.altitude,
    area_desc: area.area_desc,
    ceiling: area.ceiling,
    circles: area.circles,
    geocodes: area.geocodes,
    geometry: area.geometry,
    kind: area.kind,
    multipolygons: area.multipolygons,
    polygons: area.polygons,
    predefined_area_id: area.predefined_area_id,
  };
}

export function infoToCreate(info: CapInfoPublic): CapInfoCreate {
  return {
    areas: (info.areas ?? []).map(areaToCreate),
    audience: info.audience,
    categories: info.categories,
    certainty: info.certainty,
    contact: info.contact,
    description: info.description,
    effective: info.effective,
    event: info.event,
    event_codes: info.event_codes,
    expires: info.expires,
    headline: info.headline,
    instruction: info.instruction,
    language: info.language,
    onset: info.onset,
    parameters: info.parameters,
    resources: (info.resources ?? []).map((resource) => ({
      deref_uri: resource.deref_uri,
      digest: resource.digest,
      mime_type: resource.mime_type,
      resource_desc: resource.resource_desc,
      size: resource.size,
      uri: resource.uri,
    })),
    response_types: info.response_types,
    sender_name: info.sender_name,
    severity: info.severity,
    urgency: info.urgency,
    web: info.web,
  };
}

const isRetiredProduct = (item: CapNameValue) =>
  item.value_name === PRODUCT_PARAMETER && item.value === "Advisory";

/**
 * An information block the desk does not edit, without a retired product the
 * API would refuse on every save. Another service's warning is kept as sent.
 */
function carriedInfo(info: CapInfoPublic, imported: boolean): CapInfoCreate {
  const block = infoToCreate(info);
  return imported
    ? block
    : {
        ...block,
        parameters: (block.parameters ?? []).filter(
          (item) => !isRetiredProduct(item)
        ),
      };
}

/** Another service's retired product and its colour, to send back as they came. */
function importedLevel(
  parameters: CapNameValue[],
  importSource: string | null | undefined
): CapNameValue[] | undefined {
  if (!(importSource && parameters.some(isRetiredProduct))) {
    return;
  }
  return parameters.filter(
    (item) =>
      item.value_name === PRODUCT_PARAMETER ||
      item.value_name === AWARENESS_PARAMETER
  );
}

/** The text carries the All Clear mark: it warns of nothing, whatever its severity. */
export const isAllClear = (
  info: Pick<CapInfoPublic, "response_types" | "severity">
): boolean => partLevel(info) === "all-clear";

/** The words and the level that an answer "still an All Clear" is given for. */
const judged = ({ colour, fields, product }: AlertFormState): string =>
  JSON.stringify([
    product,
    colour,
    fields.severity,
    fields.headline,
    fields.event,
    fields.description,
    fields.instruction,
  ]);

/**
 * A yes does not outlive what it was said about: after any change of the words or the
 * level it is asked again. A no stays: the text warns.
 */
export const answerReconsidered = (
  prev: AlertFormState,
  next: AlertFormState
): AlertFormState =>
  next.allClear && judged(prev) !== judged(next)
    ? { ...next, allClear: null }
    : next;

/** A saved draft back into the form, plus what the form must carry over untouched. */
export function formFromAlert(
  alert: CapAlertPublic,
  catalogue: GmsCatalogue
): { form: AlertFormState; carryOver: EditCarryOver } {
  const [first, ...rest] = alert.info ?? [];
  const parameters = first?.parameters ?? [];
  const productValue = parameterValue(parameters, PRODUCT_PARAMETER);
  const product = PRODUCTS.find((item) => item === productValue) ?? null;
  return {
    form: {
      ...(first && isAllClear(first) && { allClear: null }),
      areas: (first?.areas ?? []).map(areaToCreate),
      categories: first?.categories ?? [],
      colour: colourFromAwareness(
        catalogue,
        parameterValue(parameters, AWARENESS_PARAMETER)
      ),
      fields: {
        certainty: first?.certainty ?? "Unknown",
        contact: first?.contact ?? "",
        description: first?.description ?? "",
        effective: grenadaInput(first?.effective),
        event: first?.event ?? "",
        expires: grenadaInput(first?.expires),
        headline: first?.headline ?? "",
        instruction: first?.instruction ?? "",
        language: first?.language ?? "en",
        note: alert.note ?? "",
        onset: grenadaInput(first?.onset),
        scope: alert.scope,
        senderName: first?.sender_name ?? "",
        severity: first?.severity ?? "Unknown",
        status: alert.status,
        urgency: first?.urgency ?? "Unknown",
        web: first?.web ?? "",
      },
      product,
      importedLevel: importedLevel(parameters, alert.import_source),
      retiredProduct: parameters.some(isRetiredProduct),
      sectors: parseSectors(parameterValue(parameters, SECTORS_PARAMETER)),
      sourceParameters: parameters.filter((item) =>
        SOURCE_PARAMETERS.has(item.value_name)
      ),
    },
    carryOver: {
      infoExtras: {
        audience: first?.audience,
        event_codes: first?.event_codes,
        resources: first ? infoToCreate(first).resources : [],
        response_types: first?.response_types,
      },
      otherInfo: rest.map((info) =>
        carriedInfo(info, Boolean(alert.import_source))
      ),
      otherParameters: parameters.filter(
        (item) => !MANAGED_PARAMETERS.has(item.value_name)
      ),
      removedFromOtherInfo:
        !alert.import_source &&
        rest.some((info) => (info.parameters ?? []).some(isRetiredProduct)),
    },
  };
}

/** The first reason the draft cannot be saved yet, or null. */
export function blockingError(
  form: AlertFormState,
  catalogue: GmsCatalogue
): string | null {
  const { fields } = form;
  if (
    !(
      fields.headline.trim() &&
      fields.event.trim() &&
      fields.description.trim()
    )
  ) {
    return "Headline, event, and description are required.";
  }
  if (form.allClear === null) {
    return "Say whether this text is still an All Clear, at the top of the form.";
  }
  if (form.categories.length === 0) {
    return "Select at least one CAP category.";
  }
  if (!(form.product || form.importedLevel)) {
    const choose = "Choose the product: Outlook, Watch or Warning.";
    return form.retiredProduct
      ? `This draft had Advisory, which is no longer offered. ${choose} For a green advisory, issue a green GMS alert in the GMS portal.`
      : choose;
  }
  if (form.product && needsColour(catalogue, form.product) && !form.colour) {
    return `Choose a colour for this ${form.product}.`;
  }
  return null;
}

function buildInfo(
  form: AlertFormState,
  catalogue: GmsCatalogue,
  carryOver: EditCarryOver | null
): CapInfoCreate {
  const { fields } = form;
  const extras = carryOver?.infoExtras;
  return {
    ...extras,
    // Without a clear yes the text warns: with the mark no list of warnings would show it.
    ...(!form.allClear &&
      extras?.response_types && {
        response_types: extras.response_types.filter(
          (type) => type !== "AllClear"
        ),
      }),
    areas: form.areas,
    categories: form.categories,
    certainty: fields.certainty,
    contact: fields.contact.trim() || null,
    description: fields.description.trim(),
    effective: grenadaInputToIso(fields.effective),
    event: fields.event.trim(),
    expires: grenadaInputToIso(fields.expires),
    headline: fields.headline.trim(),
    instruction: fields.instruction.trim() || null,
    language: fields.language.trim() || "en",
    onset: grenadaInputToIso(fields.onset),
    parameters: [
      ...(form.product
        ? levelParameters(catalogue, form.product, form.colour)
        : (form.importedLevel ?? [])),
      ...sectorParameters(form.sectors),
      ...form.sourceParameters,
      ...(carryOver?.otherParameters ?? []),
    ],
    sender_name: fields.senderName.trim() || null,
    severity: fields.severity,
    urgency: fields.urgency,
    web: fields.web.trim() || null,
  };
}

/** A new desk alert is always an Alert: Updates come from Issue Update, Cancels from Cancel. */
export function buildCreatePayload(
  form: AlertFormState,
  catalogue: GmsCatalogue
): CapAlertCreate {
  return {
    info: [buildInfo(form, catalogue, null)],
    msg_type: "Alert",
    note: form.fields.note.trim() || null,
    scope: form.fields.scope,
    status: form.fields.status,
  };
}

/**
 * PATCH body for a saved draft. Message type, sender, identifier, references
 * and incidents are left out, so FastAPI keeps them; every info block is sent
 * because the API replaces the list as a whole.
 */
export function buildUpdatePayload(
  form: AlertFormState,
  catalogue: GmsCatalogue,
  carryOver: EditCarryOver
): CapAlertUpdate {
  return {
    info: [buildInfo(form, catalogue, carryOver), ...carryOver.otherInfo],
    note: form.fields.note.trim(),
    scope: form.fields.scope,
    status: form.fields.status,
  };
}
