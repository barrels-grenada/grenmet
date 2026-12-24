import type { TableState } from "@barrelsgd/api-client";
import { tableState } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { ReactNode } from "react";
import { PayrollStepUpForm } from "./payroll-step-up";

/** Shown in place of a section the person cannot read. Never hidden silently. */
export function PayrollNoAccess({ what }: { what: string }) {
  // Only the first letter: "Bank and GL export settings" keeps its GL.
  const inside = what.charAt(0).toLowerCase() + what.slice(1);
  return (
    <section
      aria-label={what}
      className="bg-card rounded-xl border p-4 text-sm"
    >
      <p className="font-medium">No access to {inside}</p>
      <p className="text-muted-foreground">
        Your account does not have the payroll permission this needs. Ask the
        owner to assign it if you need it.
      </p>
    </section>
  );
}

/** Two-step verification is required before this section loads or saves. */
export function PayrollMfaRequired({
  securityUrl,
  what,
}: {
  securityUrl: string;
  what: string;
}) {
  return (
    <section
      aria-label={what}
      className="border-warning bg-card rounded-xl border p-4 text-sm"
      role="alert"
    >
      <p className="font-medium">Two-step verification is needed</p>
      <p className="text-muted-foreground">
        {what} needs a fresh sign-in with your authenticator app or a recovery
        code. Confirm it in account security, then sign in again and open this
        page.
      </p>
      <p className="mt-2 flex flex-wrap gap-4">
        <a className="text-info underline" href={securityUrl}>
          Open account security
        </a>
        <a className="text-info underline" href="/signin">
          Sign in again
        </a>
      </p>
    </section>
  );
}

/** A fresh authenticator code is needed before this section loads (#3934). */
export function PayrollStepUpRequired({ what }: { what: string }) {
  return (
    <section
      aria-label={what}
      className="border-warning bg-card space-y-2 rounded-xl border p-4 text-sm"
    >
      <p className="font-medium">Confirm it's you</p>
      <p className="text-muted-foreground" role="alert">
        {what} for the whole organisation needs a current code from your
        authenticator app, or your passkey. It stays open for a few minutes.
      </p>
      <PayrollStepUpForm />
    </section>
  );
}

export function PayrollLoading({ what }: { what: string }) {
  return (
    <p className="text-muted-foreground text-sm" role="status">
      Loading {what.toLowerCase()}…
    </p>
  );
}

export function PayrollEmpty({ children }: { children: ReactNode }) {
  return (
    <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-center text-sm">
      {children}
    </p>
  );
}

/** Inline failure from a button press. Never a raw code. */
export function PayrollProblem({
  children,
  securityUrl,
  stepUp,
}: {
  children: ReactNode;
  securityUrl?: string;
  /** Show the code form: the refusal was `step_up_required`. */
  stepUp?: boolean;
}) {
  return (
    <div className="space-y-2">
      <p
        className="border-destructive text-destructive rounded-lg border p-3 text-sm"
        role="alert"
      >
        {children}
        {securityUrl ? (
          <>
            {" "}
            <a className="underline" href={securityUrl}>
              Open account security
            </a>
          </>
        ) : null}
      </p>
      {stepUp ? <PayrollStepUpForm /> : null}
    </div>
  );
}

export function ProvisionalBadge() {
  return <Badge variant="light-warning">PROVISIONAL</Badge>;
}

export function RuleStateBadge({ state }: { state: TableState }) {
  return state === tableState.PROVISIONAL ? (
    <ProvisionalBadge />
  ) : (
    <Badge variant="light-success">Confirmed</Badge>
  );
}
