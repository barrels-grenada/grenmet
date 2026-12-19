"use client";

// Start your business (ADR-0066, #2048; design: docs/design/bookings.md, Studio,
// "Start your business"). One form in three short parts (the business, what kind
// it is, the services it starts with) beside a preview of the booking page those
// choices make. The preview is the point of the screen: a new owner sees their
// own name over a priced list of services before anything is created.
//
// The idempotency key is made on mount and kept after a fault the first attempt
// may have survived; every other refusal rotates it, and the person check is
// solved again because its tokens are single-use.

import type {
  BookingBusinessType,
  BookingStarterTemplate,
} from "@barrelsgd/api-client";
import { Turnstile } from "@barrelsgd/bookings-web/components/turnstile";
import { formatMoney } from "@barrelsgd/bookings-web/lib/booking-format";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { cn } from "@barrelsgd/ui/lib/utils";
import {
  useActionState,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { startBusinessAction } from "@/app/studio/signup/actions";
import { BusinessTypeIcon } from "@/components/home/business-type-icon";
import { CARD, PRIMARY_ACTION } from "@/components/studio/studio-ui";
import { BUSINESS_TYPES, businessTypeLabel } from "@/lib/business-types";
import { keepValuesOnSubmit } from "@/lib/keep-values";
import type { ActionState } from "@/lib/studio-action-state";
import { IDLE } from "@/lib/studio-action-state";
import { rotatesKey } from "@/lib/studio-view";
import { useHydrated } from "@/lib/use-hydrated";

const CURRENCY = "XCD";
const NO_TEMPLATE = "";

/** Templates that bring services; "blank" is the same as starting with none. */
function withServices(
  templates: readonly BookingStarterTemplate[],
  type: BookingBusinessType | undefined
): BookingStarterTemplate[] {
  return templates.filter(
    (template) =>
      template.business_type === type && template.services.length > 0
  );
}

function minutes(duration: number): string {
  if (duration < 60) {
    return `${duration} min`;
  }
  const hours = Math.floor(duration / 60);
  const rest = duration % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export interface StartBusinessFormProps {
  /** The account's own name (empty when it has none), for the preview's provider line. */
  ownerName: string;
  templates: readonly BookingStarterTemplate[];
  trialDays: number;
  /** Cloudflare Turnstile public key; empty means no widget. */
  turnstileSiteKey: string;
}

export function StartBusinessForm({
  ownerName,
  templates,
  trialDays,
  turnstileSiteKey,
}: StartBusinessFormProps) {
  const hydrated = useHydrated();
  const [name, setName] = useState("");
  const [town, setTown] = useState("");
  const [type, setType] = useState<BookingBusinessType | undefined>();
  const [template, setTemplate] = useState(NO_TEMPLATE);
  const [key, setKey] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [resets, setResets] = useState(0);
  const noticeRef = useRef<HTMLDivElement>(null);
  const ids = {
    name: useId(),
    town: useId(),
    townHelp: useId(),
    services: useId(),
    notice: useId(),
  };

  useEffect(() => {
    setKey(crypto.randomUUID());
  }, []);

  const offered = useMemo(
    () => withServices(templates, type),
    [templates, type]
  );
  const chosen = offered.find((item) => item.key === template);

  const chooseType = useCallback(
    (next: BookingBusinessType) => {
      setType(next);
      // A new kind of business starts on its first suggested list, or none.
      setTemplate(withServices(templates, next)[0]?.key ?? NO_TEMPLATE);
    },
    [templates]
  );

  const run = useCallback(
    async (previous: ActionState, data: FormData): Promise<ActionState> => {
      const result = await startBusinessAction(previous, data);
      if (result.status === "error") {
        if (rotatesKey(result.kind)) {
          setKey(crypto.randomUUID());
        }
        // Turnstile tokens are single-use: solve again before the next try.
        setToken(null);
        setResets((count) => count + 1);
      }
      return result;
    },
    []
  );
  const [state, formAction, pending] = useActionState(run, IDLE);

  useEffect(() => {
    if (state.status === "error") {
      noticeRef.current?.focus();
    }
  }, [state]);

  const waitingForCheck = Boolean(turnstileSiteKey) && !token;
  // A refused try spends the person check, so the obvious gaps keep the button off.
  const complete = name.trim() !== "" && type !== undefined;
  const ready =
    hydrated && key !== "" && complete && !waitingForCheck && !pending;

  return (
    <form
      aria-describedby={state.status === "error" ? ids.notice : undefined}
      className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start"
      noValidate
      onSubmit={keepValuesOnSubmit(formAction)}
    >
      <div className="flex min-w-0 flex-col gap-6">
        <section
          aria-labelledby="start-business-heading"
          className={cn(CARD, "space-y-4")}
        >
          <h2
            className="text-foreground text-lg font-semibold"
            id="start-business-heading"
          >
            Your business
          </h2>
          <div className="space-y-2">
            <Label htmlFor={ids.name}>Business name</Label>
            <Input
              autoComplete="organization"
              className="min-h-11"
              id={ids.name}
              maxLength={120}
              name="name"
              onChange={(event) => setName(event.target.value)}
              placeholder="For example, Glow Nail Studio"
              required
              value={name}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={ids.town}>
              Town{" "}
              <span className="text-muted-foreground font-normal">
                (optional)
              </span>
            </Label>
            <Input
              aria-describedby={ids.townHelp}
              autoComplete="address-level2"
              className="min-h-11"
              id={ids.town}
              maxLength={80}
              name="town"
              onChange={(event) => setTown(event.target.value)}
              placeholder="For example, St. George's"
              value={town}
            />
            <p className="text-muted-foreground text-sm" id={ids.townHelp}>
              Shown with your name when you choose to be listed on Barrels
              Bookings.
            </p>
          </div>
        </section>

        <fieldset className={cn(CARD, "min-w-0 space-y-4")}>
          <legend className="text-foreground float-left w-full text-lg font-semibold">
            What kind of business is it?
          </legend>
          <div className="clear-both grid grid-cols-2 gap-2 sm:grid-cols-3">
            {BUSINESS_TYPES.map((item) => (
              <label className="relative block" key={item}>
                <input
                  checked={type === item}
                  className="peer sr-only"
                  name="businessType"
                  onChange={() => chooseType(item)}
                  required
                  type="radio"
                  value={item}
                />
                <span
                  className={cn(
                    "border-border bg-background text-foreground flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border px-3 text-sm font-medium transition-colors duration-[120ms]",
                    "hover:bg-muted peer-checked:border-primary peer-checked:bg-primary/5 peer-checked:text-primary",
                    "peer-focus-visible:outline-ring peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2"
                  )}
                >
                  <BusinessTypeIcon className="size-5" type={item} />
                  {businessTypeLabel(item)}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset
          aria-describedby={ids.services}
          className={cn(CARD, "min-w-0 space-y-4")}
          disabled={!type}
        >
          <legend className="text-foreground float-left w-full text-lg font-semibold">
            Services to start with
          </legend>
          <p
            className="text-muted-foreground clear-both text-sm"
            id={ids.services}
          >
            {type
              ? "Suggested names, lengths and prices. You can change, add or remove any of them afterwards."
              : "Choose what kind of business it is first."}
          </p>
          {type ? (
            <div className="grid gap-2">
              {offered.map((item) => (
                <TemplateOption
                  checked={template === item.key}
                  key={item.key}
                  onChoose={() => setTemplate(item.key)}
                  template={item}
                />
              ))}
              <label className="relative block">
                <input
                  checked={template === NO_TEMPLATE}
                  className="peer sr-only"
                  name="template"
                  onChange={() => setTemplate(NO_TEMPLATE)}
                  type="radio"
                  value={NO_TEMPLATE}
                />
                <span className={OPTION}>
                  <span className="text-foreground font-semibold">
                    Start with no services
                  </span>
                  <span className="text-muted-foreground mt-1 block text-sm">
                    {offered.length === 0
                      ? "We have no suggested list for this kind of business yet. Add your own services after this step."
                      : "Add your own services after this step."}
                  </span>
                </span>
              </label>
            </div>
          ) : null}
        </fieldset>
      </div>

      <div className="flex min-w-0 flex-col gap-6 lg:sticky lg:top-20">
        <PagePreview
          name={name}
          ownerName={ownerName}
          services={chosen?.services ?? []}
          town={town}
          type={type}
        />

        <div className={cn(CARD, "space-y-4")}>
          <input name="idempotencyKey" type="hidden" value={key} />
          <input name="turnstileToken" type="hidden" value={token ?? ""} />
          <Turnstile
            onToken={setToken}
            resetKey={resets}
            siteKey={turnstileSiteKey}
          />
          {state.status === "error" ? (
            <div
              className="border-destructive/40 bg-destructive/5 text-foreground space-y-1 rounded-lg border p-3 text-sm"
              id={ids.notice}
              ref={noticeRef}
              role="alert"
              tabIndex={-1}
            >
              <p className="font-semibold">{state.message}</p>
              <p>{state.nextStep}</p>
            </div>
          ) : null}
          <button className={PRIMARY_ACTION} disabled={!ready} type="submit">
            {pending ? "Creating your business…" : "Create my business"}
          </button>
          <p className="text-muted-foreground text-sm" role="status">
            {pending
              ? "Setting up your page, your services and your hours."
              : `Free for ${trialDays} days. Your booking page stays closed until you open it.`}
          </p>
        </div>
      </div>
    </form>
  );
}

const OPTION = cn(
  "border-border bg-background block cursor-pointer rounded-xl border p-4 transition-colors duration-[120ms]",
  "hover:bg-muted peer-checked:border-primary peer-checked:bg-primary/5",
  "peer-focus-visible:outline-ring peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2"
);

function TemplateOption({
  checked,
  onChoose,
  template,
}: {
  checked: boolean;
  onChoose: () => void;
  template: BookingStarterTemplate;
}) {
  return (
    <label className="relative block">
      <input
        checked={checked}
        className="peer sr-only"
        name="template"
        onChange={onChoose}
        type="radio"
        value={template.key}
      />
      <span className={OPTION}>
        <span className="text-foreground font-semibold">{template.label}</span>
        <ul className="mt-2 grid gap-1 text-sm">
          {template.services.map((service) => (
            <li
              className="flex items-baseline justify-between gap-3"
              key={service.name}
            >
              <span className="text-foreground min-w-0">{service.name}</span>
              <span className="text-muted-foreground shrink-0 tabular-nums">
                {minutes(service.duration_min)},{" "}
                {formatMoney(service.price_minor, CURRENCY)}
              </span>
            </li>
          ))}
        </ul>
      </span>
    </label>
  );
}

/**
 * The booking page these choices make, drawn in the public page's own order:
 * the business name first, then its services. Decorative for screen readers
 * apart from its heading: everything in it is already in the form.
 */
function PagePreview({
  name,
  ownerName,
  services,
  town,
  type,
}: {
  name: string;
  ownerName: string;
  services: BookingStarterTemplate["services"];
  town: string;
  type: BookingBusinessType | undefined;
}) {
  const shown = name.trim() || "Your business name";
  return (
    <section
      aria-labelledby="start-preview-heading"
      className={cn(CARD, "space-y-4")}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2
          className="text-foreground text-lg font-semibold"
          id="start-preview-heading"
        >
          Your booking page
        </h2>
        <span className="text-muted-foreground text-sm">Not open yet</span>
      </div>
      <div
        aria-hidden="true"
        className="bg-ground border-border overflow-hidden rounded-2xl border"
      >
        <div className="bg-background space-y-1 px-4 pt-5 pb-4">
          <p
            className={cn(
              "text-2xl leading-tight font-bold tracking-tight break-words",
              name.trim() ? "text-foreground" : "text-muted-foreground"
            )}
          >
            {shown}
          </p>
          <p className="text-muted-foreground text-sm">
            {[type ? businessTypeLabel(type) : null, town.trim() || null]
              .filter(Boolean)
              .join(", ") || "Kind of business and town"}
          </p>
        </div>
        <div className="space-y-2 p-3">
          {services.length > 0 ? (
            services.map((service) => (
              <div
                className="bg-background flex min-h-14 items-center justify-between gap-3 rounded-xl px-3 py-2"
                key={service.name}
              >
                <span className="min-w-0">
                  <span className="text-foreground block text-sm font-semibold">
                    {service.name}
                  </span>
                  <span className="text-muted-foreground block text-xs">
                    {ownerName
                      ? `${minutes(service.duration_min)} with ${ownerName}`
                      : minutes(service.duration_min)}
                  </span>
                </span>
                <span className="text-foreground shrink-0 text-sm font-semibold tabular-nums">
                  {formatMoney(service.price_minor, CURRENCY)}
                </span>
              </div>
            ))
          ) : (
            <p className="bg-background text-muted-foreground rounded-xl px-3 py-4 text-sm">
              Your services appear here. Add them after this step.
            </p>
          )}
          <p className="text-foreground px-1 pt-1 text-xs">
            Booking by Barrels
          </p>
        </div>
      </div>
      <p className="text-muted-foreground text-sm">
        Monday to Friday, 9 to 5, to begin with. Next you set your hours, your
        logo and how customers pay.
      </p>
    </section>
  );
}
