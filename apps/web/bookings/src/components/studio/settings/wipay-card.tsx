"use client";

// Settings > Payments > "WiPay account": the business's own WiPay merchant
// account. The four states (not set up, sandbox, sandbox verified, live) are
// words, not colour alone. Secrets are write-only: the three fields are empty
// on every render, a saved secret shows as "Saved", and the answers never carry
// one. Owners and admins see the forms; members see the state in words only.

import type { MerchantAccountPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useActionState, useEffect, useId, useRef } from "react";
import {
  saveWipayAccountAction,
  setWipayEnabledAction,
  startWipayTestCheckoutAction,
} from "@/app/studio/[orgSlug]/settings/wipay-actions";
import { keepValuesOnSubmit } from "@/lib/keep-values";
import type { ActionState } from "@/lib/studio-action-state";
import { IDLE } from "@/lib/studio-action-state";
import { useHydrated } from "@/lib/use-hydrated";
import type { WipayTestNotice } from "@/lib/wipay-account";
import { WIPAY_STATE_TEXT, wipayState } from "@/lib/wipay-account";
import { SettingsResult } from "./settings-ui";

const SECTION =
  "scroll-mt-6 space-y-4 rounded-lg border border-border p-4 md:p-6";
const TARGET = "min-h-11";

export interface WipayCardProps {
  /** The stored WiPay account, or null when none is saved yet. */
  account: MerchantAccountPublic | null;
  editable: boolean;
  orgSlug: string;
  /** The result of the sandbox test checkout, from the return query. */
  testNotice: WipayTestNotice | null;
  /** Set when the account could not be read; the card says to reload. */
  unavailable: boolean;
}

export function WipayCard({
  account,
  editable,
  orgSlug,
  testNotice,
  unavailable,
}: WipayCardProps) {
  const state = wipayState(account);
  const copy = WIPAY_STATE_TEXT[state];
  const headingId = useId();
  const hasSecrets = account?.has_credentials === true;

  return (
    <section aria-labelledby={headingId} className={SECTION} id="wipay">
      <div className="space-y-1">
        <h3 className="text-lg font-semibold" id={headingId}>
          WiPay account
        </h3>
        <p className="text-muted-foreground text-sm">
          Take deposits through WiPay into your own merchant account. Barrels
          never holds the money.
        </p>
      </div>

      {testNotice ? (
        <p
          className="border-border bg-muted rounded-lg border p-3 font-medium"
          role="status"
        >
          {testNotice.message}
        </p>
      ) : null}

      {unavailable ? (
        <p className="text-muted-foreground text-sm" role="status">
          We could not load your WiPay account. Reload the page to try again.
        </p>
      ) : null}

      {editable ? null : (
        <p className="text-muted-foreground text-sm">
          Only an owner or admin can see or change the WiPay account.
        </p>
      )}

      {editable && !unavailable ? (
        <>
          <p>
            <span className="font-semibold">Status: {copy.label}.</span>{" "}
            <span className="text-muted-foreground">{copy.detail}</span>
          </p>

          <EnableToggle
            enabled={account?.enabled === true}
            hasSecrets={hasSecrets}
            orgSlug={orgSlug}
          />

          <AccountForm
            account={account}
            hasSecrets={hasSecrets}
            orgSlug={orgSlug}
          />

          {state === "sandbox" || state === "sandbox_verified" ? (
            <TestCheckout hasSecrets={hasSecrets} orgSlug={orgSlug} />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function EnableToggle({
  enabled,
  hasSecrets,
  orgSlug,
}: {
  enabled: boolean;
  hasSecrets: boolean;
  orgSlug: string;
}) {
  const [state, action, pending] = useActionState(
    setWipayEnabledAction.bind(null, orgSlug),
    IDLE
  );
  const labelId = useId();
  let switchLabel = enabled ? "Switch off" : "Switch on";
  if (pending) {
    switchLabel = "Saving...";
  }
  return (
    <form action={action} className="space-y-2">
      {/* The wanted value is a field, not the button's: a save resent after
          "Confirm it's you" has no submit button (#3672). */}
      <input name="enabled" type="hidden" value={enabled ? "false" : "true"} />
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium" id={labelId}>
          Take WiPay deposits: {enabled ? "on" : "off"}
        </span>
        <Button
          aria-checked={enabled}
          aria-labelledby={labelId}
          className={TARGET}
          disabled={pending || !hasSecrets}
          role="switch"
          size="touch"
          type="submit"
          variant={enabled ? "default" : "outline"}
        >
          {switchLabel}
        </Button>
      </div>
      {hasSecrets ? null : (
        <p className="text-muted-foreground text-sm">
          Save the account first, then switch WiPay on.
        </p>
      )}
      <SettingsResult pending={pending} state={state} />
    </form>
  );
}

function AccountForm({
  account,
  hasSecrets,
  orgSlug,
}: {
  account: MerchantAccountPublic | null;
  hasSecrets: boolean;
  orgSlug: string;
}) {
  const [state, action, pending] = useActionState(
    saveWipayAccountAction.bind(null, orgSlug),
    IDLE
  );
  const formRef = useRef<HTMLFormElement>(null);
  const hydrated = useHydrated();
  const numberId = useId();
  const keyId = useId();
  const secretId = useId();
  const hintId = useId();

  // A saved form clears its secret boxes: they are never shown again.
  useEffect(() => {
    if (state.status === "success") {
      formRef.current?.reset();
    }
  }, [state]);

  const savedText = (saved: boolean): string =>
    saved ? "Saved. Type a new one to replace it." : "Not saved yet.";

  return (
    <form
      aria-describedby={hintId}
      className="grid gap-4"
      onSubmit={keepValuesOnSubmit(action)}
      ref={formRef}
    >
      <p className="text-muted-foreground text-sm" id={hintId}>
        Find these in your WiPay merchant dashboard. They are stored encrypted
        and never shown again. Leave a box empty to keep what is saved.
      </p>
      <div className="space-y-1">
        <Label className="font-medium" htmlFor={numberId}>
          WiPay account number
        </Label>
        <Input
          autoComplete="off"
          className="h-11"
          id={numberId}
          inputMode="numeric"
          maxLength={20}
          name="accountNumber"
          placeholder={account ? "Saved. Type a new number to replace it." : ""}
        />
        <p className="text-muted-foreground text-sm">
          {account ? "Account number on file." : "Not saved yet."}
        </p>
      </div>
      <div className="space-y-1">
        <Label className="font-medium" htmlFor={keyId}>
          WiPay API key
        </Label>
        <Input
          autoComplete="new-password"
          className="h-11"
          id={keyId}
          name="apiKey"
          placeholder={hasSecrets ? "Saved. Type a new key to replace it." : ""}
          type="password"
        />
        <p className="text-muted-foreground text-sm">{savedText(hasSecrets)}</p>
      </div>
      <div className="space-y-1">
        <Label className="font-medium" htmlFor={secretId}>
          WiPay webhook secret
        </Label>
        <Input
          autoComplete="new-password"
          className="h-11"
          id={secretId}
          name="webhookSecret"
          placeholder={
            account?.has_webhook_secret
              ? "Saved. Type a new secret to replace it."
              : ""
          }
          type="password"
        />
        <p className="text-muted-foreground text-sm">
          {savedText(account?.has_webhook_secret === true)}
        </p>
      </div>
      <SettingsResult pending={pending} state={state} />
      <div>
        <Button
          className={TARGET}
          disabled={pending || !hydrated}
          size="touch"
          type="submit"
        >
          {pending ? "Saving..." : "Save WiPay account"}
        </Button>
      </div>
    </form>
  );
}

function TestCheckout({
  hasSecrets,
  orgSlug,
}: {
  hasSecrets: boolean;
  orgSlug: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    startWipayTestCheckoutAction.bind(null, orgSlug),
    IDLE
  );
  return (
    <form action={action} className="space-y-2">
      <p className="text-muted-foreground text-sm">
        A test checkout charges 1.00 XCD to the sandbox account and sends you to
        WiPay. It proves the account works. No money moves to a customer.
      </p>
      <Button
        className={TARGET}
        disabled={pending || !hasSecrets}
        size="touch"
        type="submit"
        variant="outline"
      >
        {pending ? "Opening WiPay..." : "Run a test checkout"}
      </Button>
      <SettingsResult pending={pending} state={state} />
    </form>
  );
}
