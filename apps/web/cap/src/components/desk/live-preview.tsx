"use client";

import type {
  CapSeverity,
  CapStatus,
  CapUrgency,
  GmsCataloguePublic,
  GmsColour,
} from "@barrelsgd/api-client";
import { EmailText } from "@barrelsgd/ui/components/email-text";
import { cn } from "@barrelsgd/ui/lib/utils";
import { motion } from "motion/react";
import { useGmsCatalogue } from "@/components/desk/gms-catalogue";
import { severityForColour } from "@/lib/desk/cap/cap-levels";
import { SEVERITY_HEX } from "@/lib/desk/cap/cap-severity";

export interface LivePreviewProps {
  areaDesc: string;
  /** GMS colour, when chosen; the band follows it rather than severity. */
  colour?: GmsColour | null;
  contact: string;
  description: string;
  effective: string;
  expires: string;
  headline: string;
  instruction: string;
  /** "Orange · Heat Watch" — replaces the severity · urgency label. */
  levelHeading?: string;
  /** Outlooks show in neutral blue, never a warning colour. */
  outlook?: boolean;
  /** Where the public reads it: the weather site of this environment. */
  publicHost?: string;
  senderName: string;
  severity: CapSeverity;
  urgency: CapUrgency;
}

/** --gm-blue-ink: Outlooks are a heads-up, never a warning colour. */
const OUTLOOK_HEX = "#1565e6";

/** Yellow, orange and grey fills need dark text; the rest take white. */
const DARK_TEXT_SEVERITIES = new Set<CapSeverity>([
  "Moderate",
  "Severe",
  "Unknown",
]);

function bandStyle(
  catalogue: GmsCataloguePublic,
  severity: CapSeverity,
  colour: GmsColour | null | undefined,
  outlook: boolean | undefined
): { background: string; color: string } {
  // Hex, not CSS variables: Motion interpolates the band colour and cannot
  // animate var(). SEVERITY_HEX follows the colour ↔ severity pairing.
  if (outlook) {
    return { background: OUTLOOK_HEX, color: "var(--gm-text-inverse)" };
  }
  const shown = colour ? severityForColour(catalogue, colour) : severity;
  return {
    background: SEVERITY_HEX[shown],
    color: DARK_TEXT_SEVERITIES.has(shown)
      ? "var(--gm-text-primary)"
      : "var(--gm-text-inverse)",
  };
}

/**
 * The public-facing alert, live, next to the form that produces it. The
 * existing review step (AlertWorkflow) only shows this after submission —
 * seeing it while still editing catches a wrong severity colour or a missing
 * area before it reaches submit.
 */
export function LivePreview({
  headline,
  severity,
  urgency,
  areaDesc,
  effective,
  expires,
  description,
  instruction,
  senderName,
  contact,
  colour,
  levelHeading,
  outlook,
  publicHost,
}: LivePreviewProps) {
  const catalogue = useGmsCatalogue();
  const band = bandStyle(catalogue, severity, colour, outlook);

  return (
    <div className="border-gm-border bg-card shadow-card overflow-hidden rounded-xl border">
      <div className="border-gm-border bg-gm-surface flex items-center justify-between border-b px-4 py-2.5">
        <span className="text-gm-text-muted text-label leading-label">
          Public preview
        </span>
        <span className="text-gm-text-muted text-micro leading-micro font-mono">
          {publicHost}
        </span>
      </div>
      <motion.div
        animate={{ backgroundColor: band.background }}
        className="px-5 py-4"
        style={{ color: band.color }}
        transition={{ duration: 0.2 }}
      >
        <span className="text-label leading-label opacity-90">
          {levelHeading
            ? levelHeading.toUpperCase()
            : `${severity.toUpperCase()} · ${urgency.toUpperCase()}`}
        </span>
        <h3 className="text-body-base leading-body-base mt-1">
          {headline || "Untitled alert"}
        </h3>
      </motion.div>
      <div className="space-y-3 px-5 py-4">
        <PreviewRow label="Areas" value={areaDesc || "No area selected"} />
        <PreviewRow label="Effective" mono value={effective} />
        <PreviewRow label="Expires" mono value={expires} />
        {description ? (
          <p className="text-body-sm text-gm-text-secondary leading-body-sm">
            {description}
          </p>
        ) : null}
        {instruction ? (
          <div className="bg-gm-surface-panel rounded-md px-3 py-2.5">
            <p className="text-gm-sky-ink text-label leading-label">
              What to do
            </p>
            <p className="text-body-sm leading-body-sm mt-0.5">{instruction}</p>
          </div>
        ) : null}
      </div>
      <div className="border-gm-border text-gm-text-muted text-micro leading-micro border-t px-5 py-3">
        Issued by <span className="font-semibold">{senderName}</span> ·{" "}
        <EmailText text={contact} />
      </div>
    </div>
  );
}

function PreviewRow({
  label,
  value,
  mono,
}: {
  label: string;
  mono?: boolean;
  value: string;
}) {
  return (
    <div className="text-body-sm leading-body-sm flex gap-2">
      <span className="text-gm-text-primary w-16 flex-shrink-0 font-semibold">
        {label}
      </span>
      <span
        className={
          mono ? "text-gm-text-secondary font-mono" : "text-gm-text-secondary"
        }
      >
        {value || "Not set"}
      </span>
    </div>
  );
}

export interface ReadinessChecklistProps {
  hasArea: boolean;
  /** Event carries an OASIS event term (#1308); absent while the flag is off. */
  hasEventTerm?: boolean;
  /** A real warning needs one, and a copy starts without. */
  hasExpiry: boolean;
  /** Product chosen, and a colour for every product except an Outlook. */
  hasLevel: boolean;
  hasMessage: boolean;
  riskAssessed: boolean;
  status: CapStatus;
}

/** Only what the status decides. Who sees a warning also depends on its scope. */
const STATUS_MEANING: Record<CapStatus, string> = {
  Actual: "a real warning",
  Draft: "not shown to the public",
  Exercise: "practice, not a real warning",
  System: "not shown to the public",
  Test: "practice, not a real warning",
};

export function ReadinessChecklist({
  hasEventTerm,
  hasExpiry,
  hasLevel,
  hasMessage,
  riskAssessed,
  hasArea,
  status,
}: ReadinessChecklistProps) {
  const items = [
    { ok: hasMessage, text: "Headline, event and description present" },
    ...(hasEventTerm === undefined
      ? []
      : [{ ok: hasEventTerm, text: "Event has a standard OASIS event term" }]),
    { ok: hasLevel, text: "Product and colour chosen" },
    { ok: riskAssessed, text: "Severity, urgency, certainty assessed" },
    { ok: hasArea, text: "At least one area selected" },
    { ok: hasExpiry, text: "Expiry time set" },
    // Information, always ticked: an unticked Exercise invites a switch to Actual.
    { ok: true, text: `Status is ${status}: ${STATUS_MEANING[status]}` },
  ];
  return (
    <div className="border-gm-border bg-card shadow-card rounded-xl border p-4">
      <span className="text-gm-text-muted text-label leading-label">
        Ready to submit
      </span>
      <ul className="mt-2.5 space-y-1.5">
        {items.map((item) => (
          <li
            className="text-body-sm leading-body-sm flex items-center gap-2"
            key={item.text}
            style={{
              color: item.ok
                ? "var(--gm-text-primary)"
                : "var(--gm-text-secondary)",
            }}
          >
            <motion.span
              animate={{
                backgroundColor: item.ok ? "#b9ee63" : "rgba(0,0,0,0)",
              }}
              className={cn(
                "flex size-4 flex-shrink-0 items-center justify-center rounded-full border",
                item.ok ? "border-gm-risk-green" : "border-gm-border"
              )}
              transition={{ duration: 0.15 }}
            >
              {item.ok ? (
                <motion.svg
                  animate={{ pathLength: 1, opacity: 1 }}
                  fill="none"
                  height="8"
                  initial={{ pathLength: 0, opacity: 0 }}
                  stroke="var(--gm-risk-green)"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2.5"
                  viewBox="0 0 10 8"
                  width="10"
                >
                  <motion.path d="M1 4L3.5 6.5L9 1" />
                </motion.svg>
              ) : null}
            </motion.span>
            {item.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
