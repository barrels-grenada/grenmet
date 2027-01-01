"use client";

import type { GuidanceSystem, ProductGuidance } from "@barrelsgd/api-client";
import { capCreateEscalation } from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { ProductContentView } from "@barrelsgd/gms/components/product-content";
import type {
  ProductField,
  ProductKind,
  ProductValues,
  StoredProduct,
} from "@barrelsgd/gms/products";
import {
  capInsertTargets,
  emptyProduct,
  emptyRainChances,
  forecastSchedule,
  grenadaDate,
  isBulletin,
  isComposedForecastField,
  isForecastKind,
  isMarineKind,
  isRainChanceNotGiven,
  localDateTime,
  MARINE_FORECAST_AREA,
  PRODUCT_KINDS,
  parameterKey,
  productFields,
  proposeBulletinNumber,
  TIDE_SLOTS,
} from "@barrelsgd/gms/products";
import { weatherSentence } from "@barrelsgd/gms/weather-types";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Card } from "@barrelsgd/ui/components/ui/card";
import {
  Field,
  FieldContent,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupTextarea,
} from "@barrelsgd/ui/components/ui/input-group";
import { Tabs, TabsList, TabsTrigger } from "@barrelsgd/ui/components/ui/tabs";
import { cn } from "@barrelsgd/ui/lib/utils";
import { useForm, useStore } from "@tanstack/react-form";
import { format, isValid, parseISO } from "date-fns";
import { Plus, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import {
  loadProductHistoryAction,
  loadProductsAction,
  previewProductAction,
  saveProductAction,
} from "@/app/(admin)/wxproducts/product-actions";
import { DeskLayout } from "@/components/document/desk-layout";
import { PageHeader } from "@/components/layout/page-header";
import { AlmanacFillButton } from "@/components/wxproducts/almanac-fill-button";
import type { PdfPreviewRequest } from "@/components/wxproducts/forecast-pdf-frame";
import { ProductPdfPreview } from "@/components/wxproducts/product-pdf-preview";
import { RainChanceDialog } from "@/components/wxproducts/rain-chance-dialog";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import { PAGE_ACCOUNT_STATUS } from "@/lib/page-account";
import { useAccountClient } from "@/lib/page-account-client";
import { reportError } from "@/lib/report-error";
import {
  ABOVE_GREEN_MESSAGE,
  isAboveGreen,
} from "@/lib/wxproducts/alert-level";
import {
  derivedTideTexts,
  emptyKeys,
  emptyTideTexts,
  fillDate,
  readableDate,
  tidePeriod,
} from "@/lib/wxproducts/almanac-fill";
import { bulletinExample } from "@/lib/wxproducts/bulletin-examples";
import { visibleProductFields } from "@/lib/wxproducts/visible-fields";
import { CapForecastPicker } from "./cap-forecast-picker";
import { ClimateFigures } from "./climate-figures";
import type { ClimateComparison } from "./climate-observed-fill";
import {
  ClimateObservedFill,
  climateComparison,
  OBSERVED_METRICS,
} from "./climate-observed-fill";
import type { FillApply } from "./dated-fill-button";
import { useEregisterCan } from "./eregister-access";
import { ImpactMatrixPanel } from "./impact-matrix-panel";
import { NhcGuidanceEditor } from "./nhc-guidance-editor";
import { NhcMarineGuidancePanel } from "./nhc-marine-guidance";
import { ProductActionBar } from "./product-action-bar";
import { ProductDiscardDialog } from "./product-discard-dialog";
import { ProductErrorSummary } from "./product-error-summary";
import {
  ProductFieldControl,
  sectionParts,
  startsRow,
} from "./product-field-control";
import type { HistoryItem } from "./product-history-panel";
import { ProductHistoryPanel } from "./product-history-panel";
import { ProductList } from "./product-list";
import type { ProductProblem } from "./product-problems";
import { productProblems } from "./product-problems";
import { ProductRangeControl } from "./product-range-control";
import { ProductWithdrawDialog } from "./product-withdraw-dialog";
import { useCanRaiseToWarning } from "./raise-access";
import type { WarningLevel } from "./raise-to-warning-dialog";
import { RaiseToWarningDialog } from "./raise-to-warning-dialog";
import { RegisterFillButton } from "./register-fill-button";
import { isSeaGroup, SectionHints } from "./section-hints";
import { WarningRaisedNote } from "./warning-raised-note";

const DAY_KEY_PREFIX = /^(day[1-4])/u;

function productTabLabel(kind: ProductKind) {
  if (kind === "marine-forecast") return "Marine forecast";
  if (isForecastKind(kind)) return kind.charAt(0).toUpperCase() + kind.slice(1);
  if (kind === "tsunami") return "Tsunami / Earthquake";
  return PRODUCT_KINDS[kind];
}

const EVENING_DAY_DATE = /^day[1-4]Date$/u;
const COMPUTED_FORECAST_FIELDS = [
  "issuedAt",
  "validFrom",
  "validTo",
  "validity",
  "area",
  "forecaster",
  "advisories",
];
const FORECAST_AREA = "Grenada, Carriacou and Petite Martinique";
/** FastAPI derives a climate bulletin's validity from its issue date (until the next 15th). */
const CLIMATE_COMPUTED_FIELDS = ["validFrom", "validTo", "validity"];
/**
 * Alerts: the validity sentence is rendered from valid from/to (owner decision
 * 4, #1197) and the yearly archive reference is set by FastAPI on first save.
 */
const BULLETIN_COMPUTED_FIELDS = ["validity", "reference"];
const WAVE_MIN = /^(day\d)?[Ww]aveHeightMin$/u;
const WAVE_MAX = /^(day\d)?[Ww]aveHeightMax$/u;
const WEATHER_TYPE = /^(day\d)?[Ww]eatherType$/u;
/** Tides, sun, moon and the midday reading are true only of their own date. */
const DATED_VALUE =
  /^(day\d)?([Tt]ide\d(Type|Time|Height)|[Ss]unrise|[Ss]unset|sunsetToday|sunriseTomorrow|moonrise|moonset|moonPhase|moonPhaseDate|observedTemperature)$/u;
const DAY_FIELD = /^day([1-4])(.*)$/u;
/**
 * Where an earlier issue holds this field for the same date: an outlook day is
 * found by its date, not its number. Null when that issue did not cover it.
 */
function sourceKey(key: string, fresh: ProductValues, source: ProductValues) {
  const [, day, name] = DAY_FIELD.exec(key) ?? [];
  if (!day) return key;
  const date = fresh[`day${day}Date`];
  const match = [1, 2, 3, 4].find((n) => source[`day${n}Date`] === date);
  return match ? `day${match}${name}` : null;
}
/**
 * The forecast a new one may start from: the latest by issue time among those
 * published as they stand, so an unfinished edit is never offered.
 */
function lastIssuedForecast(
  products: readonly StoredProduct[],
  kind: ProductKind
) {
  const issued = products.filter(
    (product) =>
      product.kind === kind && product.publishedRevision === product.revision
  );
  const issuedAt = (product: StoredProduct) => product.values.issuedAt ?? "";
  issued.sort((a, b) => issuedAt(b).localeCompare(issuedAt(a)));
  return issued[0] ?? null;
}
/** Names the date: it is not the latest while that one has an unfinished edit. */
function startLabel(source: StoredProduct) {
  const issued = formatComputedValue(
    source.values.issuedAt?.slice(0, 10) ?? "",
    "date"
  );
  return issued
    ? `Start from issue of ${issued}`
    : "Start from an earlier issue";
}
/** What a copied forecast left empty and how to fill it: three sentences at most. */
function copyNote(
  kind: ProductKind,
  fresh: ProductValues,
  source: ProductValues
) {
  const issuedOn = source.issuedAt?.slice(0, 10) ?? "";
  const issued = formatComputedValue(issuedOn, "date");
  const earlierNight =
    kind === "evening" && issuedOn < (fresh.issuedAt?.slice(0, 10) ?? "");
  const empty = [1, 2, 3, 4].filter(
    (n) => sourceKey(`day${n}Weather`, fresh, source) === null
  );
  const days =
    empty.length > 1
      ? `Days ${empty.slice(0, -1).join(", ")} and ${empty.at(-1)} are`
      : `Day ${empty[0]} is`;
  const leftOut = {
    evening:
      "Tide and sun times were left out. Tides are filled again where the tide table has them; type the sun times.",
    midday:
      "Tide and sun times and the midday temperature were left out. Tides and temperature are filled again where there is a reading; type the sun times.",
    morning:
      "Tide and sun times were left out and are filled again where the tables have them.",
    other:
      "Tide, sun and moon times were left out and are filled again where the tables have them.",
  };
  return [
    `Copied from the ${PRODUCT_KINDS[kind]}${issued ? ` issued ${issued}` : " issued earlier"}${earlierNight ? ", so Tonight's text was written for an earlier night" : ""}; check every section against current conditions.`,
    kind === "evening" && empty.length
      ? `${days} empty and must be written.`
      : "",
    leftOut[
      kind === "evening" || kind === "midday" || kind === "morning"
        ? kind
        : "other"
    ],
  ]
    .filter(Boolean)
    .join(" ");
}
/** Forecasts always cover the whole state and are issued by the signed-in forecaster; FastAPI enforces the same on save. */
function withIssuer(
  kind: ProductKind,
  values: ProductValues,
  forecaster: string
): ProductValues {
  if (!isForecastKind(kind)) return { ...values, forecaster };
  const area =
    kind === "marine-forecast" ? MARINE_FORECAST_AREA : FORECAST_AREA;
  return { ...values, area, forecaster };
}
const DAY_SECTION = /^Day (\d)$/u;
const LEGACY_BY_GROUP: Record<string, string[]> = {
  Wind: ["wind"],
  Marine: ["seaState"],
  "Seas and swell": ["seaState"],
  Tides: ["highTides", "lowTides"],
  Visibility: ["visibility"],
};
const STRUCTURED_BY_GROUP: Record<string, string[]> = {
  Wind: ["windDirFrom", "windSpeedMin"],
  Marine: ["seaStateFrom", "waveHeightMin"],
  "Seas and swell": ["seaStateFrom", "waveHeightMin"],
  Tides: TIDE_SLOTS.map((n) => `tide${n}Time`),
  Visibility: ["visibilityMin"],
};
/** Morning sun times were free text "Sunrise"/"Sunset" before 9 Nov 2026. */
const MORNING_ASTRONOMY_LEGACY = {
  legacy: ["sunrise", "sunset"],
  structured: ["sunsetToday", "sunriseTomorrow"],
};
/** Older products stored these as free text; show it until re-entered. */
function legacyNote(kind: ProductKind, section: string, values: ProductValues) {
  const { group, prefix } = sectionParts(section);
  const morningSun = kind === "morning" && group === "Astronomy";
  const legacy = morningSun
    ? MORNING_ASTRONOMY_LEGACY.legacy
    : LEGACY_BY_GROUP[group];
  const structured = morningSun
    ? MORNING_ASTRONOMY_LEGACY.structured
    : STRUCTURED_BY_GROUP[group];
  if (!(legacy && structured)) return null;
  if (structured.some((name) => values[parameterKey(prefix, name)]))
    return null;
  const text = legacy
    .map((name) => values[parameterKey(prefix, name)])
    .filter(Boolean)
    .join(" · ");
  return text ? (
    <p className="text-muted-foreground text-xs">Previous format: {text}</p>
  ) : null;
}
const PERIOD_PREFIXES = ["", "day1", "day2", "day3", "day4"];
/** Forecast issue/validity and evening day dates come from the schedule, not the forecaster. */
function isComputedField(kind: ProductKind, key: string) {
  if (key === "forecaster") return true;
  if (isComposedForecastField(key) && composedFrom(kind, key)) return true;
  if (kind === "climate-bulletin") return CLIMATE_COMPUTED_FIELDS.includes(key);
  if (isBulletin(kind)) return BULLETIN_COMPUTED_FIELDS.includes(key);
  return (
    isForecastKind(kind) &&
    (COMPUTED_FORECAST_FIELDS.includes(key) || EVENING_DAY_DATE.test(key))
  );
}
/** Structured field each composed text key is built from (e.g. `wind` ← `windDirFrom`). */
const COMPOSED_SOURCE: Record<string, string> = {
  wind: "windDirFrom",
  seaState: "seaStateFrom",
  swell: "swellDir",
  visibility: "visibilityMin",
  highTides: "tide1Time",
  lowTides: "tide1Time",
};
/** Only hide text FastAPI composes for this kind; a cyclone's `wind` is free text. */
function composedFrom(kind: ProductKind, key: string) {
  const day = DAY_KEY_PREFIX.exec(key)?.[1] ?? "";
  const name = day
    ? key.charAt(day.length).toLowerCase() + key.slice(day.length + 1)
    : key;
  const source = COMPOSED_SOURCE[name];
  return (
    source !== undefined &&
    productFields(kind).some((f) => f.key === parameterKey(day, source))
  );
}
/** Formats scheduled dates for the read-only issue summary. */
export function formatComputedValue(value: string, type?: string) {
  if (type !== "date" && type !== "datetime-local") return value;
  const parsed = parseISO(value);
  if (!(value && isValid(parsed))) return value;
  return format(parsed, type === "date" ? "d MMM yyyy" : "d MMM yyyy, HH:mm");
}
/** The hours a tab of the evening forecast covers, or null without a usable issue date. */
function periodHours(issueDate: string, prefix: string) {
  const covered = forecastSchedule("evening", issueDate)?.periods.find(
    (item) => item.prefix === prefix
  );
  if (!covered) return null;
  const hour = (value: string) => format(parseISO(value), "h a");
  return {
    // Tonight starts on the issue date, which the form shows already.
    day: prefix ? format(parseISO(covered.date), "EEE d MMM") : "",
    hours: `${hour(covered.validFrom)} to ${hour(covered.validTo)}`,
  };
}
/** The IDs of the date and the hours that a tab shows, so it names none that is absent. */
function periodDescription(id: string, issueDate: string, prefix: string) {
  const covered = periodHours(issueDate, prefix);
  if (!covered) return;
  return covered.day ? `${id}-day ${id}-hours` : `${id}-hours`;
}
function PeriodTabLabel({
  id,
  issueDate,
  label,
  prefix,
}: {
  id: string;
  issueDate: string;
  label: string;
  prefix: string;
}) {
  const covered = periodHours(issueDate, prefix);
  return (
    <span className="flex flex-col items-start text-left">
      <span>
        <span id={`${id}-name`}>{label}</span>
        {covered?.day ? (
          <span className="font-normal">
            , <span id={`${id}-day`}>{covered.day}</span>
          </span>
        ) : null}
      </span>
      {covered ? (
        <span className="text-xs font-normal" id={`${id}-hours`}>
          {covered.hours}
        </span>
      ) : null}
    </span>
  );
}
function ForecastPeriodFields({
  evening,
  period,
  children,
}: {
  evening: boolean;
  period: string;
  children: ReactNode;
}) {
  if (!evening) return <div className="space-y-4">{children}</div>;
  return (
    <div
      aria-labelledby={`evening-${period || "tonight"}-tab-name`}
      className="space-y-4"
      id="evening-period-panel"
      role="tabpanel"
    >
      {children}
    </div>
  );
}

function ProductEditor({
  kind,
  initial,
  issueDate,
  onSaved,
  onDirty,
  onBusy,
  disabled,
  controls,
  archive,
  sourceEditionIds,
  existingSystems,
  issuedProducts,
  lastIssued,
  onRaising,
  covered,
  refusals,
}: {
  /** The newest products, for proposing the next bulletin number; null until loaded. */
  issuedProducts: readonly StoredProduct[] | null;
  lastIssued: StoredProduct | null;
  sourceEditionIds: string[];
  existingSystems: GuidanceSystem[];
  archive: ReactNode;
  controls: ReactNode;
  kind: ProductKind;
  initial: StoredProduct | null;
  issueDate: string;
  onSaved: (product: StoredProduct) => void;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  /** Whether the question about raising a warning is shown. Keep it the same function. */
  onRaising: (shown: boolean) => void;
  /** Hides all but the question about raising a warning, which is drawn elsewhere. */
  covered: boolean;
  disabled: boolean;
  /** How often the desk was refused its products since it was opened. */
  refusals: number;
}) {
  const [id] = useState(() => initial?.id ?? crypto.randomUUID());
  const [revision, setRevision] = useState(initial?.revision ?? 0);
  const [publishedRevision, setPublishedRevision] = useState(
    initial?.publishedRevision ?? null
  );
  const sessionUser = useSessionUser();
  const client = useAccountClient();
  const [start] = useState(() =>
    withIssuer(
      kind,
      initial?.values ?? emptyProduct(kind, issueDate),
      sessionUser.full_name ?? sessionUser.email
    )
  );
  const [guidance, setGuidance] = useState<ProductGuidance | null>(
    initial?.guidance ?? null
  );
  const [guidanceBaseline, setGuidanceBaseline] = useState(() =>
    JSON.stringify(initial?.guidance ?? null)
  );
  const [previewGuidance, setPreviewGuidance] = useState<string | null>(null);
  const [baseline, setBaseline] = useState(start);
  const can = useEregisterCan();
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [rainChanceOpen, setRainChanceOpen] = useState(false);
  const [raiseOpen, setRaiseOpen] = useState(false);
  const canRaise = useCanRaiseToWarning();
  const [raisedKey, setRaisedKey] = useState("");
  const [preview, setPreview] = useState<ProductValues | null>(null);
  const [previewWarnings, setPreviewWarnings] = useState<string[]>([]);
  const [pdfRequest, setPdfRequest] = useState<PdfPreviewRequest | null>(null);
  const [pdfExpanded, setPdfExpanded] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [changeSummary, setChangeSummary] = useState("");
  const [period, setPeriod] = useState("");
  const [message, setMessage] = useState("");
  // A copy replaces the values, so panels that report on them start again.
  const [copies, setCopies] = useState(0);
  const latestCopy = useRef(0);
  // A new form, or a copy that is not saved yet, fills itself.
  const automatic = !initial && revision === 0;
  const climateFillEdits = useRef(new Map<string, number>());
  const [climateRead, setClimateRead] = useState<ClimateComparison>();
  const canReadClimate = can("wxproducts.products.draft");
  const climateWritable =
    !disabled && publishedRevision === null && canReadClimate;
  // A pending read is dropped when one of its own fields was edited, or when a
  // save or preview is under way. Writing elsewhere does not stop a fill.
  const edits = useRef(new Map<string, number>());
  const held = useRef(0);
  const suggested = useRef(new Map<string, { date: string; value: string }>());
  // Which date a period's tides were read for, and whether anyone changed them
  // since. They are one unit: a change of date replaces them all.
  const tideSource = useRef(
    new Map<string, { corrected: boolean; date: string }>()
  );
  // The date of a corrected tide that a change of date replaced. The form says so for
  // every following date, until a tide is edited: the date field can pass through
  // other dates while somebody types.
  const lostTides = useRef(new Map<string, string>());
  // The date each dated value belongs to: the one it was filled for, or the one
  // in force when it was typed ("" when there was none). A key without an entry
  // belongs to the date the product had when it was opened.
  const valueDates = useRef(new Map<string, string>());
  const [openedFor] = useState(() =>
    Object.fromEntries(
      PERIOD_PREFIXES.map((prefix) => [
        prefix,
        fillDate(start, issueDate, prefix) ?? "",
      ])
    )
  );
  // Periods whose last tide read failed, was dropped or found nothing.
  const [tideBad, setTideBad] = useState<Record<string, boolean>>({});
  const [problems, setProblems] = useState<ProductProblem[]>([]);
  const [summaryFocus, setSummaryFocus] = useState(0);
  const [focusTarget, setFocusTarget] = useState<{ id: string } | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [pending, startTransition] = useTransition();
  const rememberFocus = useKeepFocus(pending);
  // After a refusal the history and the previews go, because they came from the API. So does an
  // answer that is still on its way. What somebody typed stays.
  const refused = useRef(refusals);
  useEffect(() => {
    if (refused.current === refusals) return;
    refused.current = refusals;
    setHistory([]);
    setPreview(null);
    setPreviewWarnings([]);
    setPreviewGuidance(null);
    setPdfRequest(null);
    setPdfExpanded(false);
    setReviewed(false);
    setRainChanceOpen(false);
  }, [refusals]);
  const [defaultValues, setDefaultValues] = useState(start);
  const [tideRows, setTideRows] = useState<Record<string, number>>(() =>
    Object.fromEntries(
      PERIOD_PREFIXES.map((prefix) => [
        prefix,
        Math.max(
          1,
          ...TIDE_SLOTS.filter(
            (n) =>
              start[parameterKey(prefix, `tide${n}Time`)] ||
              start[parameterKey(prefix, `tide${n}Type`)]
          )
        ),
      ])
    )
  );
  const form = useForm({ defaultValues });
  // Alerts are numbered per event. A new alert is offered the next number at its
  // issue time, or at the time the form opened (in Grenada) while that is empty.
  // One opened from the archive, or published, keeps the number it has.
  const issuedAt = useStore(form.store, (state) => state.values.issuedAt ?? "");
  const [openedAt] = useState(() =>
    new Date(Date.now() - 4 * 3_600_000).toISOString().slice(0, 16)
  );
  const proposedNumber =
    isBulletin(kind) && issuedProducts && !initial && publishedRevision === null
      ? proposeBulletinNumber(
          kind,
          Number.isFinite(localDateTime(issuedAt)) ? issuedAt : openedAt,
          issuedProducts,
          id
        )
      : "";
  const lastOffer = useRef({ number: "", issuedAt: "" });
  const lastWritten = useRef("");
  const numberTyped = useRef(false);
  useEffect(() => {
    const last = lastOffer.current;
    if (!proposedNumber) return;
    // Saving offers nothing new, so a number the forecaster cleared stays empty.
    if (proposedNumber === last.number && issuedAt === last.issuedAt) return;
    lastOffer.current = { number: proposedNumber, issuedAt };
    const current = form.getFieldValue("bulletinNumber") ?? "";
    // A typed number stays until the forecaster empties the field, also when it
    // equals an offer. Any other number is replaced only if the desk wrote it.
    if (current && (numberTyped.current || current !== lastWritten.current))
      return;
    if (current === proposedNumber) return;
    lastWritten.current = proposedNumber;
    // Only an untouched new form takes the number as its starting point. In any
    // other the rest of the form stays and the number is an unsaved change.
    if (
      revision > 0 ||
      JSON.stringify(form.state.values) !== JSON.stringify(baseline)
    ) {
      form.setFieldValue("bulletinNumber", proposedNumber);
      return;
    }
    const next = { ...form.state.values, bulletinNumber: proposedNumber };
    setDefaultValues(next);
    form.reset(next);
    setBaseline(next);
  }, [baseline, form, issuedAt, proposedNumber, revision]);
  // A level other than green only appears on an older alert; show it there so
  // it can be changed, otherwise it stays fixed at Green and hidden.
  const [showLevel] = useState(
    () => isBulletin(kind) && Boolean(start.level) && start.level !== "Green"
  );
  function refreshPdf(
    values: ProductValues,
    expectedRevision: number,
    open = false,
    selectedGuidance: ProductGuidance | null = guidance
  ) {
    setPdfRequest((previous) => ({
      content: {
        kind,
        values: { ...values },
        guidance: selectedGuidance ? structuredClone(selectedGuidance) : null,
      },
      expectedRevision,
      requestId: (previous?.requestId ?? 0) + 1,
      user: sessionUser,
    }));
    if (open) setPdfExpanded(true);
  }
  function edited(key: string) {
    edits.current.set(key, (edits.current.get(key) ?? 0) + 1);
    suggested.current.delete(key);
    valueDates.current.set(
      key,
      fillDate(
        form.state.values,
        issueDate,
        DAY_KEY_PREFIX.exec(key)?.[1] ?? ""
      ) ?? ""
    );
    const period = tidePeriod(key);
    const source = period === null ? undefined : tideSource.current.get(period);
    if (period !== null) lostTides.current.delete(period);
    if (period !== null && source)
      tideSource.current.set(period, { ...source, corrected: true });
  }
  function replaceValues(values: ProductValues) {
    setDefaultValues(values);
    form.reset(values);
    // Problems belonged to the old values.
    setProblems([]);
  }
  // Change only the suggested keys in the baseline. Parallel reads must not
  // absorb a forecaster's edits or undo each other's starting values.
  function writeFill(patch: ProductValues, date: string | null) {
    const texts = derivedTideTexts(patch, (key) => form.getFieldValue(key));
    for (const [key, value] of Object.entries({ ...patch, ...texts })) {
      form.setFieldValue(key, value);
      if (date && value) valueDates.current.set(key, date);
      else valueDates.current.delete(key);
      if (automatic) {
        if (date && value) suggested.current.set(key, { date, value });
        else suggested.current.delete(key);
      }
    }
    if (automatic)
      setBaseline((previous) => ({ ...previous, ...patch, ...texts }));
  }
  function beginFill(
    group: readonly ProductField[],
    prefix: string,
    date: string | null
  ) {
    const stamp = () =>
      [
        held.current,
        ...group.map(({ key }) => edits.current.get(key) ?? 0),
      ].join();
    const before = stamp();
    const current = () =>
      before === stamp() &&
      fillDate(form.state.values, issueDate, prefix) === date;
    const notes: string[] = [];
    const tides = group.some(({ fillFrom }) => fillFrom === "tides");
    if (tides)
      setTideBad((bad) => (bad[prefix] ? { ...bad, [prefix]: false } : bad));
    if (automatic && tides) {
      // The tides of a period are one unit. Only a valid date that differs from
      // the one they were read for empties them: an empty or half typed date
      // empties nothing, and typed tides were never read, so they stay.
      const source = tideSource.current.get(prefix);
      if (date && source && source.date !== date) {
        tideSource.current.delete(prefix);
        const filled = group.some(({ key }) => form.getFieldValue(key));
        writeFill(Object.fromEntries(group.map(({ key }) => [key, ""])), date);
        if (filled && source.corrected)
          lostTides.current.set(prefix, source.date);
      }
      const lost = lostTides.current.get(prefix);
      if (date && lost)
        notes.push(
          lost === date
            ? `Your change to the tides for ${readableDate(lost)} was replaced by the table.`
            : `Your change to the tides was for ${readableDate(lost)}.`
        );
    } else if (automatic) {
      // A missing or failed read must never leave yesterday's predictions.
      const stale: ProductValues = {};
      for (const { key } of group) {
        const last = suggested.current.get(key);
        if (
          last &&
          last.date !== date &&
          last.value === form.getFieldValue(key)
        )
          stale[key] = "";
      }
      if (Object.keys(stale).length) writeFill(stale, date);
    }
    const hasSuggestions =
      automatic && group.some(({ key }) => suggested.current.has(key));
    return { current, hasSuggestions, notes, values: form.state.values };
  }
  function beginClimateFill(
    group: readonly ProductField[],
    _prefix: string,
    month: string | null
  ) {
    const version = held.current;
    climateFillEdits.current = new Map(edits.current);
    if (month && automatic && climateWritable) {
      const stale: ProductValues = {};
      for (const { key } of group) {
        const offer = suggested.current.get(key);
        if (
          offer &&
          offer.date !== month &&
          offer.value === form.getFieldValue(key)
        )
          stale[key] = "";
      }
      if (Object.keys(stale).length) writeFill(stale, month);
    }
    return {
      current: () =>
        version === held.current && form.getFieldValue("month") === month,
      hasSuggestions: false,
      notes: [],
      values: form.state.values,
    };
  }
  function applyClimateFill({ patch, manual }: FillApply) {
    if (!climateWritable) return [];
    const keys = emptyKeys(patch, (key) => form.getFieldValue(key)).filter(
      (key) =>
        manual
          ? climateFillEdits.current.get(key) === edits.current.get(key)
          : !edits.current.has(key)
    );
    if (keys.length) {
      if (manual) for (const key of keys) edits.current.delete(key);
      writeFill(
        Object.fromEntries(keys.map((key) => [key, patch[key] ?? ""])),
        form.getFieldValue("month")
      );
    }
    return keys;
  }
  function applyFill({
    patch,
    prefix,
    replace = [],
    rows,
  }: FillApply): string[] {
    const keys = [
      ...new Set([
        ...emptyKeys(patch, (key) => form.getFieldValue(key)),
        ...replace.filter((key) => key in patch),
      ]),
    ];
    if (!keys.length) return [];
    if (rows > 0)
      setTideRows((current) => ({
        ...current,
        [prefix]: Math.max(current[prefix] ?? 1, rows),
      }));
    const date = fillDate(form.state.values, issueDate, prefix);
    writeFill(
      Object.fromEntries(keys.map((key) => [key, patch[key] ?? ""])),
      date
    );
    if (automatic && date && keys.some((key) => tidePeriod(key) !== null))
      tideSource.current.set(prefix, { corrected: false, date });
    return keys;
  }
  /**
   * Forecast wording usually changes little between issues, so a new forecast
   * can start from the last published one. Issue time, validity, area,
   * forecaster and the tide, sun, moon and midday readings are never carried
   * over. An evening outlook day takes the earlier wording for the same date
   * only, and stays empty when there is none. The usual review still gates
   * publication. Hazard bulletins and outlooks are not offered this: each must
   * be assessed afresh.
   */
  function startFromLastIssued(last: StoredProduct) {
    // The date at the click: the desk may have stayed open past midnight.
    const fresh = withIssuer(
      kind,
      emptyProduct(kind, grenadaDate()),
      sessionUser.full_name ?? sessionUser.email
    );
    // Only what the form shows: a hidden value would still be printed.
    const carried = Object.fromEntries(
      visibleProductFields(kind)
        .map((field) => field.key)
        .filter((key) => !(isComputedField(kind, key) || DATED_VALUE.test(key)))
        .flatMap((key) => {
          const from = sourceKey(key, fresh, last.values);
          const value = from === null ? undefined : last.values[from];
          // The gap belongs to that issue: this one asks again.
          return value === undefined || isRainChanceNotGiven(key, value)
            ? []
            : [[key, value]];
        })
    );
    replaceValues({ ...fresh, ...carried });
    // The copy starts with its dated fields empty; they are filled again.
    suggested.current.clear();
    tideSource.current.clear();
    lostTides.current.clear();
    valueDates.current.clear();
    // A fill cited values that the copy has just replaced.
    setGuidance(null);
    latestCopy.current += 1;
    setCopies(latestCopy.current);
    setReviewed(false);
    setPreview(null);
    setMessage(copyNote(kind, fresh, last.values));
  }
  const fields = visibleProductFields(kind).filter(
    (f) =>
      !(
        isComputedField(kind, f.key) ||
        (f.key === "level" && isBulletin(kind) && !showLevel) ||
        (kind === "outlook" &&
          guidance?.systems?.length &&
          [
            "systems",
            "formationChance48h",
            "formationChance7d",
            "source",
          ].includes(f.key))
      )
  );
  const sections = [...new Set(fields.map((f) => f.section))];
  /** Replace the blocking problems and move focus to the summary. */
  function fail(next: ProductProblem[]) {
    // An earlier "Draft saved" or "Preview ready" must not sit beside the problems.
    setMessage("");
    setProblems(next);
    setSummaryFocus((count) => count + 1);
  }
  function failWithMessages(messages: string[]) {
    fail(productProblems(kind, fields, messages));
  }
  function followProblem(problem: ProductProblem) {
    if (kind === "evening" && problem.period !== undefined)
      setPeriod(problem.period);
    if (problem.fieldId) setFocusTarget({ id: problem.fieldId });
  }
  // Focus the linked control once it is rendered and the form is enabled
  // (an evening day may need its tab selected first; a disabled fieldset cannot take focus).
  useEffect(() => {
    if (!focusTarget || pending || disabled) return;
    const element = document.getElementById(focusTarget.id);
    if (!element) return;
    element.focus();
    // Keep the field clear of the sticky action bar at the bottom.
    element.scrollIntoView?.({ block: "center" });
    setFocusTarget(null);
  }, [focusTarget, pending, disabled]);
  async function save(
    values: ProductValues,
    action: "draft" | "publish" | "withdraw"
  ) {
    held.current += 1;
    const result = await saveProductAction(
      {
        id,
        expectedRevision: revision,
        kind,
        values,
        guidance,
        action,
        changeSummary,
        reviewed,
      },
      sessionUser
    );
    if (!result.ok) {
      // FastAPI joins every problem of one refusal into a line each.
      failWithMessages(result.error.split("\n"));
      return result;
    }
    setProblems([]);
    setRevision(result.product.revision);
    setPublishedRevision(result.product.publishedRevision);
    setGuidance(result.product.guidance ?? null);
    setGuidanceBaseline(JSON.stringify(result.product.guidance ?? null));
    setBaseline(result.product.values);
    replaceValues(result.product.values);
    refreshPdf(
      result.product.values,
      result.product.revision,
      false,
      result.product.guidance ?? null
    );
    setPreview(null);
    setReviewed(false);
    setChangeSummary("");
    setHistory([]);
    onDirty(false);
    onSaved(result.product);
    const messageByAction = {
      draft: "Draft saved.",
      publish:
        "Published. GMS will show this product during its validity period.",
      withdraw: "Withdrawn from the public website.",
    } as const;
    setMessage(messageByAction[action]);
    return result;
  }
  /** Save the alert as a green draft, then ask FastAPI for the CAP warning draft. */
  async function raiseToWarning(
    values: ProductValues,
    level: WarningLevel,
    overrideReason?: string
  ): Promise<
    { alertId: string } | { error: string; existingAlertId?: string }
  > {
    const saved = await save({ ...values, level: "Green" }, "draft");
    // Said in the question too: the desk behind it can be hidden.
    if (!saved.ok)
      return {
        error: `The alert was not saved, so no warning was raised: ${saved.error.replaceAll("\n", " ")}`,
      };
    try {
      const raised = await capCreateEscalation({
        client,
        body: {
          product_id: id,
          revision: saved.product.revision,
          awareness_level: level,
          override_reason: overrideReason ?? null,
        },
      }).unwrap();
      setRaisedKey(raised.alert_id);
      if (!raised.created) {
        return {
          error:
            "An open warning already exists for this alert; change its colour in CAP.",
          existingAlertId: raised.alert_id,
        };
      }
      return { alertId: raised.alert_id };
    } catch (error) {
      reportError(error, "wxproducts");
      const reason = matrixRefusal(error);
      return {
        error: reason
          ? `The alert was saved, but the warning was not raised: ${reason}`
          : "The alert was saved, but the warning draft could not be created. Check your CAP permissions and try again.",
      };
    }
  }
  function submit(
    values: ProductValues,
    action: "draft" | "publish" | "withdraw"
  ) {
    rememberFocus();
    onBusy(true);
    startTransition(async () => {
      try {
        await save(values, action);
      } finally {
        onBusy(false);
      }
    });
  }
  function review(values: ProductValues) {
    rememberFocus();
    held.current += 1;
    setRainChanceOpen(false);
    setPreview(null);
    setReviewed(false);
    onBusy(true);
    const submitted = JSON.stringify(values);
    const asked = refused.current;
    startTransition(async () => {
      try {
        const result = await previewProductAction(
          {
            id,
            kind,
            values,
            guidance,
            expectedRevision: revision,
            changeSummary,
          },
          sessionUser
        );
        if (
          asked !== refused.current ||
          JSON.stringify(form.state.values) !== submitted
        )
          return;
        if (!result.ok) {
          failWithMessages([result.error]);
          return;
        }
        if (result.preview.errors.length) {
          failWithMessages(result.preview.errors);
          return;
        }
        setProblems([]);
        replaceValues(result.preview.values);
        setMessage("");
        setPreview(result.preview.values);
        setPreviewWarnings(result.preview.warnings);
        const reviewedGuidance = result.preview.guidance ?? guidance;
        setGuidance(reviewedGuidance);
        setPreviewGuidance(JSON.stringify(reviewedGuidance));
        refreshPdf(result.preview.values, revision, true, reviewedGuidance);
      } finally {
        onBusy(false);
      }
    });
  }
  return (
    <form.Subscribe selector={(s) => s.values}>
      {(values) => {
        const dirty =
          JSON.stringify(values) !== JSON.stringify(baseline) ||
          JSON.stringify(guidance) !== guidanceBaseline;
        const previewCurrent =
          preview !== null &&
          previewGuidance === JSON.stringify(guidance) &&
          JSON.stringify(preview) === JSON.stringify(values);
        const fieldErrors = new Map(
          problems.flatMap((problem) =>
            problem.fieldId ? [[problem.fieldId, problem.message] as const] : []
          )
        );
        /**
         * Picking weather types regenerates their public sentence unless the
         * forecaster has reworded it (then it is left alone).
         */
        function changeWeather(key: string, next: string) {
          const textKey = `${key}Text`;
          const current = values[textKey] ?? "";
          if (
            fields.some((g) => g.key === textKey) &&
            (!current.trim() || current === weatherSentence(values[key]))
          )
            form.setFieldValue(textKey, weatherSentence(next));
        }
        const comparisonKey = `${copies}-${revision}-${values.month}`;
        const comparison =
          canReadClimate && climateRead?.key === comparisonKey
            ? climateRead
            : undefined;
        const isOtherPeriod = (section: string) =>
          kind === "evening" && sectionParts(section).prefix !== period;
        const renderField = (f: ProductField) => {
          const metric = OBSERVED_METRICS[f.key];
          // Minimum and maximum wave height share one line.
          if (WAVE_MAX.test(f.key)) return null;
          const maxKey = f.key.replace("Min", "Max");
          const max = WAVE_MIN.test(f.key)
            ? fields.find((g) => g.key === maxKey)
            : undefined;
          if (max)
            return (
              <ProductRangeControl
                errors={{
                  min: fieldErrors.get(`${kind}-${f.key}`),
                  max: fieldErrors.get(`${kind}-${maxKey}`),
                }}
                key={f.key}
                kind={kind}
                label="Significant wave height"
                max={max}
                min={f}
                onChange={(key, next) => form.setFieldValue(key, next)}
                values={values}
              />
            );
          return (
            <form.Field key={f.key} name={f.key}>
              {(input) => (
                <ProductFieldControl
                  error={fieldErrors.get(`${kind}-${f.key}`)}
                  field={f}
                  kind={kind}
                  note={
                    kind === "climate-bulletin" && metric
                      ? climateComparison(
                          comparison,
                          metric,
                          input.state.value ?? ""
                        )
                      : undefined
                  }
                  onChange={(next) => {
                    edited(f.key);
                    if (WEATHER_TYPE.test(f.key)) changeWeather(f.key, next);
                    if (f.key === "bulletinNumber")
                      numberTyped.current = next !== "";
                    input.handleChange(next);
                  }}
                  // An older record can lack the key; a control needs a value from the start.
                  value={input.state.value ?? ""}
                />
              )}
            </form.Field>
          );
        };
        /** Values of these fields that belong to another date than `date`, with their dates. */
        function olderDates(
          group: readonly ProductField[],
          prefix: string,
          date: string | null
        ) {
          const older: Record<string, string> = {};
          if (!date) return older;
          for (const { key } of group) {
            if (!(values[key] ?? "").trim()) continue;
            const had = valueDates.current.has(key)
              ? valueDates.current.get(key)
              : openedFor[prefix];
            if (had && had !== date) older[key] = had;
          }
          return older;
        }
        const tideGroup = (prefix: string) =>
          fields.filter(
            (f) => f.fillFrom === "tides" && tidePeriod(f.key) === prefix
          );
        // Periods whose tides need a look: nothing could be read for them, or
        // what stands there belongs to another date.
        const tidesToCheck = PERIOD_PREFIXES.filter((prefix) => {
          const group = tideGroup(prefix);
          const empty = !group.some(({ key }) => (values[key] ?? "").trim());
          return (
            group.length > 0 &&
            ((empty && tideBad[prefix]) ||
              Object.keys(
                olderDates(group, prefix, fillDate(values, issueDate, prefix))
              ).length > 0)
          );
        });
        function removeTide(prefix: string, n: number) {
          const key = (slot: number, part: string) =>
            parameterKey(prefix, `tide${slot}${part}`);
          for (let slot = n; slot <= TIDE_SLOTS.length; slot++)
            for (const part of ["Type", "Time", "Height"]) {
              const target = key(slot, part);
              const source = key(slot + 1, part);
              const moved = suggested.current.get(source);
              const movedDate = valueDates.current.get(source);
              edited(target);
              if (movedDate === undefined) valueDates.current.delete(target);
              else valueDates.current.set(target, movedDate);
              if (moved) suggested.current.set(target, moved);
              form.setFieldValue(target, values[source] ?? "");
            }
          // The text FastAPI derives from the tides goes with them.
          for (const [textKey, text] of Object.entries(
            emptyTideTexts(prefix, (name) => values[name])
          ))
            form.setFieldValue(textKey, text);
          setTideRows((rows) => ({
            ...rows,
            [prefix]: Math.max(1, (rows[prefix] ?? 1) - 1),
          }));
        }
        return (
          // Editor, preview and archive side by side: always full width.
          <div
            className="@container"
            data-content-width="wide"
            hidden={covered}
          >
            <DeskLayout
              archive={archive}
              editor={
                <Card className="gap-4 p-4">
                  {controls}
                  {kind === "evening" ? (
                    <p
                      aria-live="polite"
                      className={tidesToCheck.length ? "text-sm" : "sr-only"}
                    >
                      {tidesToCheck.length
                        ? `Tides to check: ${tidesToCheck.map((prefix) => (prefix ? `Day ${prefix.slice(3)}` : "Tonight")).join(", ")}. Open the day and use Fill again.`
                        : ""}
                    </p>
                  ) : null}
                  {kind === "evening" ? (
                    <Tabs
                      onValueChange={(value) => setPeriod(String(value))}
                      value={period}
                    >
                      <TabsList
                        aria-label="Evening forecast period"
                        className="h-auto! w-full flex-wrap justify-start"
                      >
                        {PERIOD_PREFIXES.map((prefix, index) => (
                          <TabsTrigger
                            aria-controls="evening-period-panel"
                            aria-describedby={periodDescription(
                              `evening-${prefix || "tonight"}-tab`,
                              (values.issuedAt ?? "").slice(0, 10),
                              prefix
                            )}
                            aria-labelledby={`evening-${prefix || "tonight"}-tab-name`}
                            disabled={pending || disabled}
                            id={`evening-${prefix || "tonight"}-tab`}
                            key={prefix}
                            value={prefix}
                          >
                            <PeriodTabLabel
                              id={`evening-${prefix || "tonight"}-tab`}
                              issueDate={(values.issuedAt ?? "").slice(0, 10)}
                              label={index ? `Day ${index}` : "Tonight"}
                              prefix={prefix}
                            />
                          </TabsTrigger>
                        ))}
                      </TabsList>
                    </Tabs>
                  ) : null}
                  <DirtyState
                    // A change note is typed work too, also when nothing else was changed.
                    dirty={dirty || changeSummary.trim() !== ""}
                    onDirty={onDirty}
                  />
                  {preview ? (
                    <RainChanceDialog
                      empty={emptyRainChances(kind, preview).map(
                        ({ date, key, label }) => ({
                          key,
                          label: date
                            ? `${label}, ${format(parseISO(date), "EEE d MMM")}`
                            : label,
                        })
                      )}
                      onConfirm={(answers) => {
                        // The form holds the answers too, so a failed publish keeps them.
                        const complete = { ...preview, ...answers };
                        setRainChanceOpen(false);
                        replaceValues(complete);
                        setPreview(complete);
                        submit(complete, "publish");
                      }}
                      onOpenChange={setRainChanceOpen}
                      // A value that arrives meanwhile needs a new preview first.
                      open={rainChanceOpen && previewCurrent}
                      pending={pending}
                    />
                  ) : null}
                  <ProductWithdrawDialog
                    onConfirm={() => {
                      setWithdrawOpen(false);
                      submit(values, "withdraw");
                    }}
                    onOpenChange={setWithdrawOpen}
                    open={withdrawOpen}
                    pending={pending}
                  />
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3 empty:hidden">
                    <div className="flex flex-wrap gap-2">
                      {isForecastKind(kind) && revision === 0 && lastIssued ? (
                        <Button
                          disabled={pending || disabled}
                          onClick={() => startFromLastIssued(lastIssued)}
                          type="button"
                          variant="outline"
                        >
                          {startLabel(lastIssued)}
                        </Button>
                      ) : null}
                      {isBulletin(kind) && revision === 0 ? (
                        <Button
                          onClick={() => {
                            replaceValues(bulletinExample(kind, issueDate));
                            setMessage(
                              "Illustrative draft loaded. Replace the example wording and review before issuing."
                            );
                          }}
                          type="button"
                          variant="outline"
                        >
                          Load example draft
                        </Button>
                      ) : null}
                      {capInsertTargets(kind).length ? (
                        <CapForecastPicker
                          disabled={pending || disabled}
                          onInsert={(target, text) => {
                            // Asked for before a copy: the values have gone.
                            if (copies !== latestCopy.current) return;
                            const appended = [values[target], text]
                              .filter(Boolean)
                              .join("\n\n");
                            if (appended.length > 12_000)
                              throw new Error(
                                "This would exceed the forecast field limit. Select less text or shorten the existing forecast."
                              );
                            form.setFieldValue(target, appended);
                            setReviewed(false);
                            setPreview(null);
                          }}
                          targets={capInsertTargets(kind)}
                        />
                      ) : null}
                    </div>
                  </div>
                  {isBulletin(kind) && revision > 0 ? (
                    <WarningRaisedNote key={raisedKey} productId={id} />
                  ) : null}
                  {isAboveGreen(kind, values.level, values.notice) ? (
                    <p
                      className="border-destructive rounded-lg border p-3 text-sm"
                      role="alert"
                    >
                      {ABOVE_GREEN_MESSAGE}
                    </p>
                  ) : null}
                  <form
                    className="space-y-4"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (can("wxproducts.products.draft"))
                        submit(values, "draft");
                    }}
                  >
                    <ProductErrorSummary
                      focusRequest={summaryFocus}
                      onFollow={followProblem}
                      problems={problems}
                    />
                    <fieldset
                      className="space-y-4"
                      disabled={pending || disabled}
                    >
                      {(kind === "outlook" ||
                        kind === "cyclone" ||
                        kind === "marine") && (
                        <NhcGuidanceEditor
                          disabled={pending || disabled}
                          existingSystems={existingSystems}
                          guidance={guidance}
                          kind={kind}
                          onChange={(next, proposedValues) => {
                            setGuidance(next);
                            if (proposedValues) replaceValues(proposedValues);
                            setReviewed(false);
                            setPreview(null);
                          }}
                          sourceEditionIds={sourceEditionIds}
                          values={values}
                        />
                      )}
                      {(kind === "marine" || kind === "marine-forecast") && (
                        <NhcMarineGuidancePanel
                          disabled={pending || disabled}
                          guidance={guidance}
                          key={copies}
                          kind={kind}
                          onChange={(next, proposedValues) => {
                            setGuidance(next);
                            if (proposedValues) replaceValues(proposedValues);
                            setReviewed(false);
                            setPreview(null);
                          }}
                          values={values}
                        />
                      )}
                      {kind === "climate-bulletin" ? (
                        <ClimateFigures
                          issuedAt={values.issuedAt ?? ""}
                          month={values.month ?? ""}
                        />
                      ) : null}
                      <ForecastPeriodFields
                        evening={kind === "evening"}
                        period={period}
                      >
                        {sections
                          .filter(
                            // Keep every day's tide read mounted across tabs.
                            (section) =>
                              kind !== "evening" ||
                              sectionParts(section).group === "Tides" ||
                              sectionParts(section).prefix === period
                          )
                          // Hidden tide reads go last: the first section seen
                          // then has no rule above it.
                          .sort(
                            (a, b) =>
                              Number(isOtherPeriod(a)) -
                              Number(isOtherPeriod(b))
                          )
                          .map((section) => {
                            const { group, prefix } = sectionParts(section);
                            const hidden = isOtherPeriod(section);
                            const date = fillDate(values, issueDate, prefix);
                            const fillProps = {
                              automatic,
                              beginFill,
                              date,
                              onFill: applyFill,
                            };
                            const fillKey = `${copies}-${revision}-${date}`;
                            let heading = section;
                            if (kind === "evening" && period)
                              heading = DAY_SECTION.test(section)
                                ? "Weather"
                                : group;
                            const k = (name: string) =>
                              parameterKey(prefix, name);
                            const rows = hidden ? 0 : (tideRows[prefix] ?? 1);
                            const sectionFields = fields
                              .filter((f) => f.section === section)
                              .sort(
                                (a, b) =>
                                  Number(a.type === "textarea") -
                                  Number(b.type === "textarea")
                              );
                            return (
                              <section
                                aria-label={`${section} fields`}
                                className="@container space-y-3 border-t pt-4 first:border-t-0 first:pt-0"
                                hidden={hidden}
                                key={section}
                              >
                                <h2 className="text-sm leading-5 font-semibold">
                                  {heading}
                                  {group === "Wind" ? (
                                    <span className="text-muted-foreground text-xs font-normal">
                                      {" "}
                                      · {isMarineKind(kind) ? "knots" : "mph"}
                                    </span>
                                  ) : null}
                                  {isSeaGroup(group) && isMarineKind(kind) ? (
                                    <span className="text-muted-foreground text-xs font-normal">
                                      {" "}
                                      · metres
                                    </span>
                                  ) : null}
                                  {DAY_SECTION.test(section) &&
                                  values[`day${section.slice(4)}Date`] ? (
                                    <span className="text-muted-foreground font-normal">
                                      {" · "}
                                      {formatComputedValue(
                                        values[`day${section.slice(4)}Date`] ??
                                          "",
                                        "date"
                                      )}
                                    </span>
                                  ) : null}
                                </h2>
                                <div
                                  className={cn(
                                    "flex flex-wrap items-end gap-2",
                                    group === "Astronomy" &&
                                      "grid max-w-sm grid-cols-2",
                                    group === "Word of the day" && "items-start"
                                  )}
                                >
                                  {group === "Tides" ? (
                                    <div className="flex basis-full flex-col gap-2">
                                      {TIDE_SLOTS.slice(0, rows).map((n) => (
                                        <div
                                          className="flex flex-wrap items-end gap-3"
                                          key={n}
                                        >
                                          {fields
                                            .filter((f) =>
                                              f.key.startsWith(k(`tide${n}`))
                                            )
                                            .map(renderField)}
                                          <Button
                                            aria-label={`Remove tide ${n}${prefix ? ` (${section.split(" · ")[0]})` : ""}`}
                                            onClick={() =>
                                              removeTide(prefix, n)
                                            }
                                            size="icon-sm"
                                            type="button"
                                            variant="ghost"
                                          >
                                            <X />
                                          </Button>
                                        </div>
                                      ))}
                                      {rows > 0 && rows < TIDE_SLOTS.length ? (
                                        <Button
                                          className="w-fit"
                                          onClick={() =>
                                            setTideRows((r) => ({
                                              ...r,
                                              [prefix]: rows + 1,
                                            }))
                                          }
                                          size="sm"
                                          type="button"
                                          variant="outline"
                                        >
                                          <Plus data-icon="inline-start" />
                                          Add tide
                                        </Button>
                                      ) : null}
                                    </div>
                                  ) : (
                                    sectionFields.flatMap((f, index) =>
                                      startsRow(f, sectionFields[index - 1])
                                        ? [
                                            <div
                                              aria-hidden="true"
                                              className="h-0 basis-full"
                                              key={`${f.key}-row`}
                                            />,
                                            renderField(f),
                                          ]
                                        : [renderField(f)]
                                    )
                                  )}
                                </div>
                                {kind === "climate-bulletin" &&
                                canReadClimate &&
                                sectionFields.some(
                                  (f) => f.key in OBSERVED_METRICS
                                ) ? (
                                  <>
                                    <p className="text-muted-foreground text-xs">
                                      GMS has not confirmed the rule for these
                                      register figures yet: rain and wet days
                                      need every day, temperatures may miss up
                                      to three days in a month.
                                    </p>
                                    {comparison?.summary?.provisional ? (
                                      <p
                                        className="text-muted-foreground text-xs"
                                        role="status"
                                      >
                                        Register values are provisional. Some
                                        readings are awaiting acceptance.
                                      </p>
                                    ) : null}
                                    <ClimateObservedFill
                                      automatic={automatic && climateWritable}
                                      beginFill={beginClimateFill}
                                      compareOnly={!climateWritable}
                                      date={values.month ?? ""}
                                      fields={sectionFields.filter(
                                        (f) => f.key in OBSERVED_METRICS
                                      )}
                                      key={comparisonKey}
                                      onFill={applyClimateFill}
                                      onRead={(summary) =>
                                        setClimateRead({
                                          key: comparisonKey,
                                          summary,
                                        })
                                      }
                                      values={values}
                                    />
                                  </>
                                ) : null}
                                {sectionFields.some(
                                  (f) => f.fillFrom === "almanac"
                                ) ? (
                                  <AlmanacFillButton
                                    {...fillProps}
                                    fields={sectionFields.filter(
                                      (f) => f.fillFrom === "almanac"
                                    )}
                                    key={`almanac-${fillKey}`}
                                    marine={isMarineKind(kind)}
                                    older={olderDates(
                                      sectionFields.filter(
                                        (f) => f.fillFrom === "almanac"
                                      ),
                                      prefix,
                                      date
                                    )}
                                    prefix={prefix}
                                    source="almanac"
                                    values={values}
                                  />
                                ) : null}
                                {sectionFields.some(
                                  (f) => f.fillFrom === "register"
                                ) ? (
                                  <RegisterFillButton
                                    {...fillProps}
                                    fields={sectionFields.filter(
                                      (f) => f.fillFrom === "register"
                                    )}
                                    key={`register-${fillKey}`}
                                    older={olderDates(
                                      sectionFields.filter(
                                        (f) => f.fillFrom === "register"
                                      ),
                                      prefix,
                                      date
                                    )}
                                  />
                                ) : null}
                                {sectionFields.some(
                                  (f) => f.fillFrom === "tides"
                                ) ? (
                                  <AlmanacFillButton
                                    {...fillProps}
                                    fields={sectionFields.filter(
                                      (f) => f.fillFrom === "tides"
                                    )}
                                    key={`tides-${fillKey}`}
                                    marine={isMarineKind(kind)}
                                    older={olderDates(
                                      sectionFields.filter(
                                        (f) => f.fillFrom === "tides"
                                      ),
                                      prefix,
                                      date
                                    )}
                                    onOutcome={(period, found) =>
                                      setTideBad((bad) => ({
                                        ...bad,
                                        [period]: !found,
                                      }))
                                    }
                                    prefix={prefix}
                                    source="tides"
                                    values={values}
                                  />
                                ) : null}
                                <SectionHints
                                  group={group}
                                  marine={isMarineKind(kind)}
                                  prefix={prefix}
                                  values={values}
                                />
                                {legacyNote(kind, section, values)}
                              </section>
                            );
                          })}
                      </ForecastPeriodFields>
                      <div className="text-muted-foreground space-y-2 text-xs">
                        <p>
                          * Required to publish. Times: Grenada (UTC−04:00).
                        </p>
                        {isForecastKind(kind) ? (
                          <details>
                            <summary className="cursor-pointer">
                              Forecast timing and warning sources
                            </summary>
                            <p className="pt-2">
                              Validity is calculated from the issue date. Early
                              publications enter the current forecast feed at
                              their scheduled issue time. CAP alerts and hazard
                              bulletins remain the official warning sources.
                            </p>
                          </details>
                        ) : null}
                      </div>
                      <Field
                        className="items-start gap-2 [&>[data-slot=field-label]]:flex-none"
                        orientation="horizontal"
                      >
                        <FieldLabel
                          className="text-body-sm leading-body-sm"
                          htmlFor="change-summary"
                        >
                          <span aria-hidden="true">Revision note:</span>
                          <span className="sr-only">Issue / revision note</span>
                        </FieldLabel>
                        <FieldContent className="min-w-0 flex-1 gap-2">
                          <InputGroup>
                            {revision > 0 ? (
                              <InputGroupAddon
                                align="inline-start"
                                aria-hidden="true"
                                className="text-destructive pointer-events-none self-start text-xs"
                              >
                                *
                              </InputGroupAddon>
                            ) : null}
                            <InputGroupTextarea
                              aria-describedby={
                                [
                                  revision ? "change-summary-hint" : null,
                                  fieldErrors.has("change-summary")
                                    ? "change-summary-error"
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(" ") || undefined
                              }
                              aria-invalid={
                                fieldErrors.has("change-summary") || undefined
                              }
                              aria-label="Issue / revision note"
                              id="change-summary"
                              maxLength={1000}
                              onChange={(e) => setChangeSummary(e.target.value)}
                              rows={2}
                              value={changeSummary}
                            />
                          </InputGroup>
                          {revision > 0 ? (
                            <p
                              className="text-muted-foreground text-xs"
                              id="change-summary-hint"
                            >
                              Required to validate and publish a saved draft,
                              including its first publication.
                            </p>
                          ) : null}
                          {fieldErrors.has("change-summary") ? (
                            <p
                              className="text-destructive text-xs"
                              id="change-summary-error"
                            >
                              {fieldErrors.get("change-summary")}
                            </p>
                          ) : null}
                        </FieldContent>
                      </Field>
                      {isBulletin(kind) ? (
                        <ImpactMatrixPanel
                          impact={values.impact}
                          kind={kind}
                          likelihood={values.likelihood}
                        />
                      ) : null}
                      {message ? (
                        <p
                          className="rounded-lg border p-3 text-sm whitespace-pre-wrap"
                          role="status"
                        >
                          {message}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap gap-2">
                        {isBulletin(kind) && (canRaise || raiseOpen) ? (
                          <>
                            <Button
                              disabled={
                                !(canRaise && can("wxproducts.products.draft"))
                              }
                              onClick={() => setRaiseOpen(true)}
                              type="button"
                              variant="outline"
                            >
                              Raise to warning
                            </Button>
                            {raiseOpen ? (
                              <RaiseToWarningDialog
                                allowed={
                                  canRaise && can("wxproducts.products.draft")
                                }
                                impact={values.impact}
                                kind={kind}
                                likelihood={values.likelihood}
                                onOpenChange={setRaiseOpen}
                                onRaise={(level, overrideReason) =>
                                  raiseToWarning(values, level, overrideReason)
                                }
                                onShown={onRaising}
                                open
                              />
                            ) : null}
                          </>
                        ) : null}
                        {publishedRevision ? (
                          <Button
                            disabled={!can("wxproducts.products.withdraw")}
                            onClick={() => {
                              if (!changeSummary.trim()) {
                                fail([
                                  {
                                    fieldId: "change-summary",
                                    message:
                                      "Explain the withdrawal in the revision note.",
                                  },
                                ]);
                                return;
                              }
                              setWithdrawOpen(true);
                            }}
                            type="button"
                            variant="outline"
                          >
                            Withdraw publication
                          </Button>
                        ) : null}
                      </div>
                    </fieldset>
                  </form>
                  {previewCurrent && preview ? (
                    <section
                      aria-label="Publication preview"
                      className="space-y-4 rounded-lg border p-4"
                    >
                      <p className="text-sm font-semibold">
                        Review before publication
                      </p>
                      <ProductContentView content={{ kind, values: preview }} />
                      <ProductErrorSummary
                        focusRequest={0}
                        onFollow={followProblem}
                        problems={[]}
                        warnings={previewWarnings}
                      />
                      <label className="flex items-start gap-3 text-sm">
                        <input
                          checked={reviewed}
                          disabled={pending}
                          onChange={(e) => setReviewed(e.target.checked)}
                          type="checkbox"
                        />
                        I have checked the content, affected areas and validity
                        times and authorize publication.
                      </label>
                    </section>
                  ) : null}
                  {revision ? (
                    <ProductHistoryPanel
                      history={history}
                      onLoad={() =>
                        startTransition(async () => {
                          const asked = refused.current;
                          const result = await loadProductHistoryAction(id);
                          if (asked !== refused.current) return;
                          if (result.ok) setHistory(result.history);
                          else setMessage(result.error);
                        })
                      }
                      pending={pending}
                    />
                  ) : null}
                  <ProductActionBar
                    onShowProblems={() => setSummaryFocus((count) => count + 1)}
                    problemCount={problems.length}
                    status={
                      <>
                        <Badge variant="outline">
                          {revision ? `Revision ${revision}` : "New draft"}
                        </Badge>
                        {publishedRevision ? (
                          <Badge variant="light-success">
                            Published r{publishedRevision}
                          </Badge>
                        ) : (
                          <Badge variant="outline">Not published</Badge>
                        )}
                        {dirty ? (
                          <Badge variant="light-warning">Unsaved changes</Badge>
                        ) : null}
                      </>
                    }
                  >
                    <Button
                      disabled={
                        pending || disabled || !can("wxproducts.products.draft")
                      }
                      onClick={() => submit(values, "draft")}
                      type="button"
                    >
                      Save draft
                    </Button>
                    <Button
                      disabled={pending || disabled}
                      onClick={() => review(values)}
                      type="button"
                      variant="outline"
                    >
                      Validate and preview
                    </Button>
                    <Button
                      // A current, reviewed preview already passed validation;
                      // a later failed save (say, a network error) must not lock Publish.
                      disabled={
                        !(previewCurrent && reviewed) ||
                        pending ||
                        disabled ||
                        !can("wxproducts.products.publish")
                      }
                      onClick={() => {
                        if (!preview) return;
                        if (emptyRainChances(kind, preview).length)
                          setRainChanceOpen(true);
                        else submit(preview, "publish");
                      }}
                      type="button"
                    >
                      Publish to GMS
                    </Button>
                  </ProductActionBar>
                </Card>
              }
              preview={
                <ProductPdfPreview
                  busy={pending || disabled}
                  content={{ kind, values, guidance }}
                  dirty={dirty}
                  expanded={pdfExpanded}
                  key={refusals}
                  onExpandedChange={setPdfExpanded}
                  onPreview={() => refreshPdf(values, revision, true)}
                  request={pdfRequest}
                  saved={{ id, revision, publishedRevision }}
                />
              }
            />
          </div>
        );
      }}
    </form.Subscribe>
  );
}
function DirtyState({
  dirty,
  onDirty,
}: {
  dirty: boolean;
  onDirty: (dirty: boolean) => void;
}) {
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => {
    if (!dirty) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);
  return null;
}
/** The matrix rule's explanation when FastAPI refuses a raise with a 422. */
function matrixRefusal(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const { status, data } = error as { status?: number; data?: unknown };
  if (status === PAGE_ACCOUNT_STATUS) return "another person is signed in now.";
  if (status !== 422 || typeof data !== "object" || data === null) return null;
  const { detail } = data as { detail?: unknown };
  return typeof detail === "string" ? detail : null;
}

export function ProductDesk({
  description,
  kinds,
  title,
  initialKind,
  sourceEditionIds = [],
}: {
  /** Help text for this desk, under the page title. */
  description: string;
  kinds: [ProductKind, ...ProductKind[]];
  title: string;
  initialKind?: ProductKind;
  sourceEditionIds?: string[];
}) {
  const [kind, setKind] = useState(initialKind ?? kinds[0]);
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const [products, setProducts] = useState<StoredProduct[]>([]);
  // The newest page, kept while older pages are browsed or a reload fails: the
  // next alert number and the forecast to copy must not change with those.
  const [newest, setNewest] = useState<StoredProduct[] | null>(null);
  const [selected, setSelected] = useState<StoredProduct | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [dirty, setDirty] = useState(false);
  // Looked at when an answer arrives, which can be long after it was asked for.
  const unsaved = useRef(false);
  useEffect(() => {
    unsaved.current = dirty;
  }, [dirty]);
  // The question about raising a warning saves the alert first, and the colour and the
  // reason typed in it are in no record. When the products are refused while it is
  // open, the desk behind it is hidden at once and cleared when the question closes.
  const raising = useRef(false);
  const coveredNow = useRef(false);
  const [covered, setCovered] = useState(false);
  const cover = useCallback((next: boolean) => {
    coveredNow.current = next;
    setCovered(next);
  }, []);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refusals, setRefusals] = useState(0);
  const [reload, setReload] = useState(0);
  const [archivePage, setArchivePage] = useState(0);
  const deskKinds = kinds.includes(kind) ? kinds : [...kinds, kind];
  const hasAlertTabs = deskKinds.some((value) => !isForecastKind(value));
  const clearEditor = useCallback(() => {
    if (unsaved.current) return;
    setSelected(null);
    setEditorKey((key) => key + 1);
  }, []);
  const onRaising = useCallback(
    (shown: boolean) => {
      raising.current = shown;
      if (shown || !coveredNow.current) return;
      cover(false);
      clearEditor();
    },
    [clearEditor, cover]
  );
  useEffect(() => {
    if (reload < 0) return;
    let active = true;
    setLoading(true);
    setLoadError("");
    loadProductsAction(undefined, undefined, archivePage * 50)
      .then((result) => {
        if (!active) return;
        if (result.ok) {
          cover(false);
          setProducts(result.products);
          if (archivePage === 0) setNewest(result.products);
        } else if (result.refused) {
          // Access has ended: what was read leaves the screen. Only the text of a
          // product that somebody changed and did not save stays, so that no forecast
          // is lost when a sign-in ends; the API refuses to save it until they may again.
          setProducts([]);
          setNewest(null);
          setRefusals((count) => count + 1);
          if (raising.current && !unsaved.current) cover(true);
          else clearEditor();
          setLoadError(result.error);
        } else {
          // Any other failure keeps what was read, with the warning.
          setLoadError(result.error);
        }
        setLoading(false);
      })
      .catch(() => {
        if (active) {
          setLoadError("Could not load products.");
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [archivePage, clearEditor, cover, reload]);
  function leave(action: () => void) {
    if (saving) return;
    if (dirty) setDiscard(() => action);
    else action();
  }
  return (
    <div className="space-y-4">
      <PageHeader description={description} title={title} />
      <ProductDiscardDialog
        onConfirm={() => {
          discard?.();
          setDiscard(null);
        }}
        onOpenChange={(open) => {
          if (!open) setDiscard(null);
        }}
        open={discard !== null}
      />
      {covered ? <p className="text-destructive text-sm">{loadError}</p> : null}
      <ProductEditor
        archive={
          <ProductList
            error={loadError}
            loading={loading}
            onNew={() => {
              leave(() => {
                setSelected(null);
                setDirty(false);
                setEditorKey((key) => key + 1);
              });
            }}
            onPageChange={setArchivePage}
            onRetry={() => setReload((value) => value + 1)}
            onSelect={(product) => {
              leave(() => {
                setKind(product.kind);
                setSelected(product);
                setDirty(false);
                setEditorKey((key) => key + 1);
              });
            }}
            page={archivePage}
            productKind={kind}
            products={products}
            selectedId={selected?.id}
          />
        }
        controls={
          deskKinds.length > 1 ? (
            <Tabs
              className="@container"
              onValueChange={(value) => {
                const next = value as ProductKind;
                if (next === kind) return;
                leave(() => {
                  setKind(next);
                  setSelected(null);
                  setDirty(false);
                  setEditorKey((key) => key + 1);
                });
              }}
              value={kind}
            >
              <TabsList
                aria-label="Product type"
                className={cn(
                  "bg-muted h-8 w-full justify-start overflow-x-auto rounded-lg p-1 sm:justify-center",
                  hasAlertTabs &&
                    "grid h-auto grid-cols-2 gap-1 overflow-visible group-data-[orientation=horizontal]/tabs:h-auto @sm:grid-cols-3 @lg:grid-cols-4 @2xl:grid-cols-5"
                )}
              >
                {deskKinds.map((value) => (
                  <TabsTrigger
                    className={cn(
                      hasAlertTabs &&
                        "h-auto min-h-10 px-2 py-1 text-center leading-4 text-balance whitespace-normal"
                    )}
                    key={value}
                    value={value}
                  >
                    {productTabLabel(value)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          ) : null
        }
        covered={covered}
        disabled={loading}
        existingSystems={[
          ...new Map(
            products
              .flatMap((product) => product.guidance?.systems ?? [])
              .map((system) => [system.id, system])
          ).values(),
        ]}
        initial={selected}
        issueDate={grenadaDate()}
        issuedProducts={newest}
        key={`${kind}-${editorKey}`}
        kind={kind}
        lastIssued={lastIssuedForecast(newest ?? [], kind)}
        onBusy={setSaving}
        onDirty={setDirty}
        onRaising={onRaising}
        onSaved={() => {
          // Out of date until the reload answers, and unknown if it fails.
          setNewest(null);
          setArchivePage(0);
          setReload((value) => value + 1);
        }}
        refusals={refusals}
        sourceEditionIds={sourceEditionIds}
      />
    </div>
  );
}
