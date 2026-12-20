"use client";

// The prices and lengths section of one provider's card in People (#2054). It
// lists every service the provider offers, with the service's own price and
// length beside this provider's. Owners and admins set or clear the provider's
// own values per service; everyone else reads the list. A blank price or length
// means the service's own value. Each row says what was saved or cleared.

import {
  formatDuration,
  formatMoney,
} from "@barrelsgd/bookings-web/lib/booking-format";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@barrelsgd/ui/components/ui/empty";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useCallback, useEffect, useId, useState } from "react";
import {
  clearProviderOfferAction,
  saveProviderOfferAction,
} from "@/app/studio/[orgSlug]/settings/actions";
import { keepValuesOnSubmit } from "@/lib/keep-values";
import type {
  OfferFieldErrors,
  OfferRow,
  OfferState,
} from "@/lib/provider-offers";
import {
  OFFER_LENGTH_MAX,
  OFFER_LENGTH_MIN,
  ownPriceText,
} from "@/lib/provider-offers";
import { moneyInput } from "@/lib/settings-view";
import { IDLE } from "@/lib/studio-action-state";
import { useHydrated } from "@/lib/use-hydrated";
import { INPUT, keepTyped, SettingsField, SettingsResult } from "./settings-ui";

// The design spec's minimum touch target.
const TARGET = "min-h-11";

export interface ProviderOffersProps {
  currency: string;
  /** Owners and admins set and clear; members read. */
  editable: boolean;
  orgSlug: string;
  providerId: string;
  /** Null when the overrides could not be read: say so, offer no form. */
  rows: OfferRow[] | null;
}

export function ProviderOffers({
  currency,
  editable,
  orgSlug,
  providerId,
  rows,
}: ProviderOffersProps) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="border-border space-y-4 border-t pt-4"
    >
      <h3 className="font-medium" id={headingId}>
        Prices and lengths
      </h3>
      <p className="text-muted-foreground text-sm">
        What this person charges and how long they take for each service. A
        blank price or length uses the service's own. Bookings made from now on
        use these values; bookings already made keep theirs.
      </p>
      {rows === null ? (
        <p className="text-destructive font-medium" role="alert">
          Prices and lengths could not be loaded. Try again later.
        </p>
      ) : null}
      {rows !== null && rows.length === 0 ? (
        <Empty className="border-border border">
          <EmptyHeader>
            <EmptyTitle>No services for this person yet</EmptyTitle>
            <EmptyDescription>
              {editable
                ? "Tick the services they offer in the form above. Their prices and lengths appear here."
                : "An owner or admin can choose the services they offer."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {rows !== null && rows.length > 0 ? (
        <ul className="space-y-3">
          {rows.map((row) => (
            <li
              className="border-border rounded-lg border p-3"
              key={row.serviceId}
            >
              <OfferRowView
                currency={currency}
                editable={editable}
                orgSlug={orgSlug}
                providerId={providerId}
                row={row}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function OfferRowView({
  currency,
  editable,
  orgSlug,
  providerId,
  row,
}: {
  currency: string;
  editable: boolean;
  orgSlug: string;
  providerId: string;
  row: OfferRow;
}) {
  const base = `${formatMoney(row.basePriceMinor, currency)}, ${formatDuration(row.baseDurationMin)}`;
  const own = `${formatMoney(row.priceMinor, currency)}, ${formatDuration(row.durationMin)}`;
  // A clear empties the overrides, so the set-values form starts again from blank.
  const [revision, setRevision] = useState(0);
  const cleared = useCallback(() => setRevision((count) => count + 1), []);
  const summary = (
    <div className="space-y-1">
      <p className="font-medium">{row.name}</p>
      <p className="text-muted-foreground text-sm">Service: {base}</p>
      <p className="text-sm">
        This person: {own}
        {row.hasOverride ? " (set for this person)" : " (the service's own)"}
      </p>
    </div>
  );
  if (!editable) {
    return summary;
  }
  return (
    <div className="space-y-4">
      {summary}
      <OfferForm
        currency={currency}
        key={revision}
        orgSlug={orgSlug}
        providerId={providerId}
        row={row}
      />
      <ClearOffer
        hasOverride={row.hasOverride}
        onCleared={cleared}
        orgSlug={orgSlug}
        providerId={providerId}
        serviceId={row.serviceId}
      />
    </div>
  );
}

/**
 * Set this provider's price and/or length. A refusal keeps what was typed and
 * names the field at fault.
 */
function OfferForm({
  currency,
  orgSlug,
  providerId,
  row,
}: {
  currency: string;
  orgSlug: string;
  providerId: string;
  row: OfferRow;
}) {
  const [state, formAction, pending] = useActionState<OfferState, FormData>(
    saveProviderOfferAction.bind(null, orgSlug, providerId, row.serviceId),
    IDLE
  );
  const hydrated = useHydrated();
  const prefix = `offer-${providerId}-${row.serviceId}`;
  const fields: OfferFieldErrors =
    state.status === "error" ? (state.fields ?? {}) : {};

  return (
    // noValidate: the browser's min and max prompts would hide the API's own
    // wording; the action checks the same limits and names the field.
    <form
      className="grid gap-4 sm:grid-cols-2"
      noValidate
      onSubmit={keepTyped(formAction)}
    >
      <SettingsField
        error={fields.price}
        id={`${prefix}-price`}
        label={`Their price (${currency})`}
      >
        {(describedBy) => (
          <Input
            aria-describedby={describedBy}
            aria-invalid={fields.price ? true : undefined}
            className={INPUT}
            defaultValue={ownPriceText(row)}
            id={`${prefix}-price`}
            inputMode="decimal"
            name="price"
            placeholder={moneyInput(row.basePriceMinor)}
          />
        )}
      </SettingsField>
      <SettingsField
        error={fields.length}
        hint={`Whole minutes, ${OFFER_LENGTH_MIN} to ${OFFER_LENGTH_MAX}. Blank uses the service's ${row.baseDurationMin} minutes.`}
        id={`${prefix}-length`}
        label="Their length (minutes)"
      >
        {(describedBy) => (
          <Input
            aria-describedby={describedBy}
            aria-invalid={fields.length ? true : undefined}
            className={INPUT}
            defaultValue={row.ownDurationMin ?? ""}
            id={`${prefix}-length`}
            inputMode="numeric"
            max={OFFER_LENGTH_MAX}
            min={OFFER_LENGTH_MIN}
            name="length"
            placeholder={`${row.baseDurationMin}`}
            step={1}
            type="number"
          />
        )}
      </SettingsField>
      <div className="space-y-3 sm:col-span-2">
        <SettingsResult pending={pending} state={state} />
        <Button
          className={`${TARGET} w-full sm:w-auto`}
          disabled={pending || !hydrated}
          size="touch"
          type="submit"
        >
          {pending ? "Saving..." : "Save price and length"}
        </Button>
      </div>
    </form>
  );
}

/** Clears this provider's own values for one service, back to the service's own. */
function ClearOffer({
  hasOverride,
  onCleared,
  orgSlug,
  providerId,
  serviceId,
}: {
  hasOverride: boolean;
  onCleared: () => void;
  orgSlug: string;
  providerId: string;
  serviceId: string;
}) {
  const [state, formAction, pending] = useActionState<OfferState, FormData>(
    clearProviderOfferAction.bind(null, orgSlug, providerId, serviceId),
    IDLE
  );
  const hydrated = useHydrated();
  useEffect(() => {
    if (state.status === "success") {
      onCleared();
    }
  }, [state, onCleared]);
  return (
    <form className="space-y-3" onSubmit={keepValuesOnSubmit(formAction)}>
      <SettingsResult pending={pending} state={state} />
      <Button
        className={TARGET}
        disabled={!hasOverride || pending || !hydrated}
        size="touch"
        type="submit"
        variant="outline"
      >
        {pending ? "Clearing..." : "Use the service's price and length"}
      </Button>
    </form>
  );
}
