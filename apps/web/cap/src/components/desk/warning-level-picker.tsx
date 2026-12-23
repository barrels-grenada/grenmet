"use client";

import type { GmsColour } from "@barrelsgd/api-client";
import { cn } from "@barrelsgd/ui/lib/utils";
import { useId } from "react";
import { useGmsCatalogue } from "@/components/desk/gms-catalogue";
import type { GmsProduct } from "@/lib/desk/cap/cap-levels";
import {
  COLOUR_SURFACE,
  colourLabel,
  needsColour,
  severityForColour,
} from "@/lib/desk/cap/cap-levels";

interface WarningLevelPickerProps {
  colour: GmsColour | null;
  /** Why the next choice is blank on a saved warning. */
  note?: string;
  onChange: (product: GmsProduct, colour: GmsColour | null) => void;
  product: GmsProduct | null;
}

const OPTION =
  "flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-md border border-gm-border px-2 py-2 text-center font-semibold text-caption leading-caption has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-gm-blue";

/**
 * The two decisions the GMS impact-based forecasting guidelines keep apart:
 * the product (how close or certain) and the colour (how bad). The colour
 * sets the CAP severity, so the two can never disagree. An Outlook has no
 * colour yet, so the colour choice disappears for it.
 */
export function WarningLevelPicker({
  product,
  colour,
  note,
  onChange,
}: WarningLevelPickerProps) {
  const catalogue = useGmsCatalogue();
  const id = useId();
  const showColour = product !== null && needsColour(catalogue, product);

  return (
    <div className="grid gap-4">
      <fieldset
        aria-describedby={note && !product ? `${id}-product-note` : undefined}
        className="grid gap-1.5 border-none p-0"
      >
        <legend className="text-gm-text-primary text-label mb-1.5">
          Product *
        </legend>
        <div className="grid grid-cols-3 gap-1.5">
          {catalogue.products.map((item) => {
            const option = item.key as GmsProduct;
            return (
              <label
                className={cn(
                  OPTION,
                  option === product
                    ? "border-gm-navy bg-gm-navy text-gm-text-inverse"
                    : "text-gm-text-secondary hover:bg-gm-surface"
                )}
                key={option}
              >
                <input
                  checked={option === product}
                  className="sr-only"
                  name={`${id}-product`}
                  onChange={() =>
                    onChange(
                      option,
                      needsColour(catalogue, option) ? colour : null
                    )
                  }
                  type="radio"
                  value={option}
                />
                {item.label}
              </label>
            );
          })}
        </div>
        {note && !product && (
          <p
            className="text-body-sm text-gm-text-muted leading-body-sm"
            id={`${id}-product-note`}
            role="status"
          >
            {note}
          </p>
        )}
      </fieldset>

      {product === "Outlook" && (
        <p className="text-body-sm text-gm-text-muted">
          An Outlook is an early heads-up: no colour is assigned yet. The
          website shows it in neutral blue, never as a warning colour.
        </p>
      )}

      {showColour && (
        <fieldset
          aria-describedby={`${id}-colour-note`}
          className="grid gap-1.5 border-none p-0"
        >
          <legend className="text-gm-text-primary text-label mb-1.5">
            Colour *
          </legend>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {catalogue.colours.map((colourRule) => {
              const option = colourRule.key as GmsColour;
              const selected = option === colour;
              return (
                <label
                  className={cn(
                    OPTION,
                    selected ? "border-transparent" : "text-gm-text-secondary"
                  )}
                  key={option}
                  style={selected ? COLOUR_SURFACE[option] : undefined}
                >
                  <input
                    checked={selected}
                    className="sr-only"
                    name={`${id}-colour`}
                    onChange={() => onChange(product, option)}
                    type="radio"
                    value={option}
                  />
                  <span
                    aria-hidden="true"
                    className="border-gm-text-primary/20 mr-1.5 size-2.5 shrink-0 rounded-full border"
                    style={{ background: COLOUR_SURFACE[option].background }}
                  />
                  {colourLabel(catalogue, option)}
                </label>
              );
            })}
          </div>
          <p
            aria-live="polite"
            className="text-body-sm text-gm-text-muted"
            id={`${id}-colour-note`}
          >
            {colour
              ? `Sets CAP severity to ${severityForColour(catalogue, colour)}.`
              : (note ?? "Choose the impact colour from the guideline matrix.")}
          </p>
        </fieldset>
      )}
    </div>
  );
}
