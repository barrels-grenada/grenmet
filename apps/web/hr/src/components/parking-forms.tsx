"use client";

import type { ParkingPermitPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId, useState } from "react";
import { saveParkingAction } from "@/app/[orgSlug]/me/parking/actions";
import { issueDecalAction } from "@/app/[orgSlug]/parking/actions";
import { AccountForm } from "@/components/account-form";
import type {
  CoApproverChoices,
  SignatureChoice,
} from "@/components/leave-request-form";
import {
  CoApproverField,
  SignatureField,
} from "@/components/leave-request-form";
import {
  FormFields,
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import type {
  DecalFormState,
  ParkingFormState,
  ParkingValues,
} from "@/lib/parking-shared";
import {
  COMPANY_MAX,
  DECAL_MAX,
  OTHER_MAX,
  PARKING_ACTIONS,
  PARKING_CONDITIONS,
  PHONE_MAX,
  RECIPIENT_MAX,
  REGISTRATION_MAX,
} from "@/lib/parking-shared";
import { useKeptForm, useSavedDraft } from "@/lib/use-kept-form";

const IDLE: ParkingFormState = { message: "", status: "idle" };
const DECAL_IDLE: DecalFormState = { message: "", status: "idle" };

const BUTTON_CLASS = "min-h-11 aria-disabled:opacity-50";

/**
 * A new parking application, or a draft or returned one to finish. Two buttons: keep it
 * as a draft, or sign and send it.
 */
export function ParkingForm({
  coApprovers,
  departmentName,
  initial,
  orgSlug,
  permit,
  signature,
}: {
  coApprovers: CoApproverChoices;
  departmentName: string;
  initial: ParkingValues;
  orgSlug: string;
  /** The application that is changed; absent for a new one. */
  permit?: Pick<ParkingPermitPublic, "id" | "updated_at">;
  signature: SignatureChoice;
}) {
  const id = useId();
  const { form, pending, sending, state } = useKeptForm(
    saveParkingAction,
    IDLE,
    {
      keep: true,
    }
  );
  const draft = useSavedDraft(state, permit);
  const values = state.values ?? initial;
  const [action, setAction] = useState(values.action);
  return (
    <AccountForm
      {...form}
      aria-label="Parking application"
      className="grid max-w-md gap-5 text-sm"
      state={state}
    >
      <HiddenFields
        values={{
          org_slug: orgSlug,
          permit_id: draft?.id ?? "",
          shown_at: draft?.updated_at ?? "",
        }}
      />
      <FormFields sending={sending}>
        <div>
          <p>Department</p>
          <p className="font-medium">{departmentName}</p>
        </div>
        <label className="space-y-1" htmlFor={`${id}-action`}>
          <span>What are you asking for?</span>
          <select
            className={SELECT_CLASS}
            id={`${id}-action`}
            name="action"
            onChange={(event) => setAction(event.target.value)}
            required
            value={action}
          >
            {PARKING_ACTIONS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1" htmlFor={`${id}-other`}>
          <span>Details, only for Other</span>
          <Input
            className="min-h-11"
            defaultValue={values.other}
            id={`${id}-other`}
            maxLength={OTHER_MAX}
            name="other"
          />
        </label>
        <label className="space-y-1" htmlFor={`${id}-registration`}>
          <span>Vehicle registration number</span>
          <Input
            autoComplete="off"
            className="min-h-11"
            defaultValue={values.registration}
            id={`${id}-registration`}
            maxLength={REGISTRATION_MAX}
            name="registration"
            required
          />
        </label>
        <label className="space-y-1" htmlFor={`${id}-insurance-issue`}>
          <span>Vehicle insurance issued on (optional)</span>
          <Input
            className="min-h-11"
            defaultValue={values.insuranceIssue}
            id={`${id}-insurance-issue`}
            name="insurance_issue"
            type="date"
          />
        </label>
        <label className="space-y-1" htmlFor={`${id}-insurance-expiry`}>
          <span>Vehicle insurance expires on (optional)</span>
          <Input
            className="min-h-11"
            defaultValue={values.insuranceExpiry}
            id={`${id}-insurance-expiry`}
            name="insurance_expiry"
            type="date"
          />
        </label>
        <label className="space-y-1" htmlFor={`${id}-company`}>
          <span>Company (optional)</span>
          <Input
            className="min-h-11"
            defaultValue={values.company}
            id={`${id}-company`}
            maxLength={COMPANY_MAX}
            name="company"
          />
        </label>
        <label className="space-y-1" htmlFor={`${id}-phone`}>
          <span>Phone (optional)</span>
          <Input
            autoComplete="tel"
            className="min-h-11"
            defaultValue={values.phone}
            id={`${id}-phone`}
            maxLength={PHONE_MAX}
            name="phone"
            type="tel"
          />
        </label>
        <section aria-labelledby={`${id}-conditions`} className="space-y-2">
          <h2 className="font-medium" id={`${id}-conditions`}>
            Conditions you sign
          </h2>
          <ul className="list-disc space-y-1 pl-5">
            {PARKING_CONDITIONS.map((condition) => (
              <li key={condition}>{condition}</li>
            ))}
          </ul>
        </section>
        <CoApproverField choices={coApprovers} id={id} />
        <SignatureField
          href={`/${orgSlug}/me/signature`}
          id={id}
          signature={signature}
          subject="parking application"
        />
      </FormFields>
      <div className="flex flex-wrap gap-3">
        <Button
          className={BUTTON_CLASS}
          disabled={pending || signature.state !== "saved"}
          focusableWhenDisabled
          name="intent"
          type="submit"
          value="send"
        >
          Sign and send
        </Button>
        <Button
          className={BUTTON_CLASS}
          disabled={pending}
          focusableWhenDisabled
          // A draft needs no signature; the action checks the rest.
          formNoValidate
          name="intent"
          type="submit"
          value="draft"
          variant="outline"
        >
          Save as a draft
        </Button>
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

/** Records the decal that was given out for one approved application. */
export function DecalForm({
  departmentId,
  orgSlug,
  page,
  permitId,
  registration,
  today,
}: {
  departmentId: string;
  orgSlug: string;
  page: number;
  permitId: string;
  registration: string;
  today: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm(issueDecalAction, DECAL_IDLE);
  const { values } = state;
  return (
    <AccountForm
      {...form}
      aria-label={`Give out the decal for ${registration}`}
      className="grid max-w-md gap-4 pt-2"
      state={state}
    >
      <HiddenFields
        values={{
          department_id: departmentId,
          org_slug: orgSlug,
          page: String(page),
          permit_id: permitId,
        }}
      />
      <label className="space-y-1" htmlFor={`${id}-decal`}>
        <span>Decal number</span>
        <Input
          autoComplete="off"
          className="min-h-11"
          defaultValue={values?.decal}
          id={`${id}-decal`}
          maxLength={DECAL_MAX}
          name="decal"
          required
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1" htmlFor={`${id}-from`}>
          <span>Valid from</span>
          <Input
            className="min-h-11"
            defaultValue={values?.from ?? today}
            id={`${id}-from`}
            name="valid_from"
            required
            type="date"
          />
        </label>
        <label className="space-y-1" htmlFor={`${id}-to`}>
          <span>Valid to</span>
          <Input
            className="min-h-11"
            defaultValue={values?.to}
            id={`${id}-to`}
            name="valid_to"
            required
            type="date"
          />
        </label>
      </div>
      <label className="space-y-1" htmlFor={`${id}-recipient`}>
        <span>Name of the person who received it (optional)</span>
        <Input
          autoComplete="off"
          className="min-h-11"
          defaultValue={values?.recipient}
          id={`${id}-recipient`}
          maxLength={RECIPIENT_MAX}
          name="recipient"
        />
      </label>
      <Button
        className={`${BUTTON_CLASS} w-fit`}
        disabled={pending}
        focusableWhenDisabled
        type="submit"
      >
        Record the decal
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
