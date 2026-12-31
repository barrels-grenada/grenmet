"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { unstable_rethrow } from "next/navigation";
import {
  startTransition,
  useActionState,
  useId,
  useRef,
  useState,
} from "react";
import { ConfirmItsYou } from "@/components/confirm-its-you";
import {
  errorBoxClass,
  inputClass,
  labelClass,
} from "@/components/form-styles";
import type { DeleteAccountState } from "@/lib/delete-account";
import {
  CONFIRM_FIELD,
  DAYS_FIELD,
  DELETE_CONFIRMATION,
  DELETE_IDLE,
  DELETE_UNKNOWN,
  ERASE_FIELD,
  isDeleteConfirmed,
} from "@/lib/delete-account";
import { ACCOUNT_FIELD } from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import { useHydrated } from "@/lib/use-hydrated";
import { deleteMyAccountAction } from "./actions";

/** The answer can get lost on the way: the page stays, and says what is not known. */
async function deleteOrSayUnknown(
  previous: DeleteAccountState,
  formData: FormData
): Promise<DeleteAccountState> {
  try {
    return await deleteMyAccountAction(previous, formData);
  } catch (error) {
    // The way to "Your account is closed" is a redirect.
    unstable_rethrow(error);
    reportError(error, "account-delete");
    return { status: "error", message: DELETE_UNKNOWN };
  }
}

/**
 * The typed confirmation, the opt-in erase of business contact records, and
 * the one destructive button. Success redirects to `/account-deleted`.
 */
export function DeleteAccountForm({
  account,
  days = 0,
  email,
}: {
  /** The id of the account that the page was opened for: no other is deleted. */
  readonly account: string;
  /** Days in which it can be restored; 0 when it is wiped at once. */
  readonly days?: number;
  readonly email: string;
}) {
  const [state, formAction, pending] = useActionState(
    deleteOrSayUnknown,
    DELETE_IDLE
  );
  const [typed, setTyped] = useState("");
  // Held in state and sent by a hidden field: a form reset after the action
  // returns would otherwise untick the box before the automatic resubmit.
  const [erase, setErase] = useState(false);
  // The refusal this person already confirmed: a later one asks again.
  const [confirmedFor, setConfirmedFor] = useState<unknown>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const hydrated = useHydrated();
  const confirmId = useId();
  const eraseId = useId();
  const hintId = useId();
  const typedRight = isDeleteConfirmed(typed);

  return (
    <div className="max-w-md space-y-5">
      <noscript>
        <p className={errorBoxClass}>
          Deleting your account needs JavaScript. Turn it on for this site, or
          open this page in another browser.
        </p>
      </noscript>
      {state.status === "reauth" && confirmedFor !== state ? (
        <ConfirmItsYou
          hasPassword={state.hasPassword}
          message={state.message}
          onConfirmed={() => {
            // Go on with the deletion the person already asked for: nothing is retyped.
            setConfirmedFor(state);
            startTransition(() => formRef.current?.requestSubmit());
          }}
          twoStep={state.twoStep}
        />
      ) : null}
      <form action={formAction} className="space-y-5" ref={formRef}>
        {state.status === "error" ? (
          <div className={errorBoxClass} role="alert">
            {state.message}
          </div>
        ) : null}
        <input name={ACCOUNT_FIELD} type="hidden" value={account} />
        <input name={DAYS_FIELD} type="hidden" value={days} />
        <input name={ERASE_FIELD} type="hidden" value={erase ? "on" : ""} />
        <div className="flex items-start gap-3">
          <input
            checked={erase}
            className="accent-primary mt-1 size-5 shrink-0"
            id={eraseId}
            onChange={(event) => setErase(event.target.checked)}
            type="checkbox"
          />
          <label className="text-foreground text-sm" htmlFor={eraseId}>
            Also erase my details from the contact list of every business I
            booked or bought from on Barrels.
          </label>
        </div>
        <div className="space-y-2">
          <label className={labelClass} htmlFor={confirmId}>
            Type {DELETE_CONFIRMATION} to confirm
          </label>
          <input
            aria-describedby={hintId}
            autoCapitalize="characters"
            autoComplete="off"
            className={inputClass}
            id={confirmId}
            name={CONFIRM_FIELD}
            onChange={(event) => setTyped(event.target.value)}
            spellCheck={false}
            value={typed}
          />
          <p className="text-muted-foreground text-sm" id={hintId}>
            This deletes the account of{" "}
            <span className="wrap-anywhere">{email}</span>.{" "}
            {days > 0
              ? `You can restore it for ${days} days. After that it cannot be undone.`
              : "It cannot be undone."}
          </p>
        </div>
        <Button
          className="min-h-11 w-full px-5 sm:w-auto"
          disabled={!typedRight || pending || !hydrated}
          type="submit"
          variant="destructive"
        >
          {pending ? "Deleting…" : "Delete my account"}
        </Button>
      </form>
    </div>
  );
}
