import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import type { PayrollRead } from "@/lib/hr-payroll-config";

const SECTIONS = [
  { slug: "", label: "Pay periods" },
  { slug: "/rates", label: "Pay rates" },
  { slug: "/tables", label: "Pay tables" },
  { slug: "/export-settings", label: "Export settings" },
] as const;

/** Links between the payroll screens of one organisation. */
export function PayrollNav({ orgSlug }: { orgSlug: string }) {
  return (
    <nav aria-label="Payroll" className="flex flex-wrap gap-x-4">
      {SECTIONS.map((section) => (
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${orgSlug}/payroll${section.slug}` as Route}
          key={section.slug}
        >
          {section.label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * What a section says when its read did not succeed. A refusal is explained
 * and never reported; a failure is an alert, never an empty list.
 */
export function PayrollReadProblem({
  reason,
  what,
}: {
  reason: Extract<PayrollRead<unknown>, { ok: false }>["reason"];
  what: string;
}) {
  if (reason === "step-up") {
    return (
      <p className="text-muted-foreground" role="alert">
        {what} needs a fresh confirmation of your sign-in. Enter a code from
        your authenticator app in the form at the top of this page.
      </p>
    );
  }
  if (reason === "not-granted") {
    return (
      <p className="text-muted-foreground">
        You have no access to {what.toLowerCase()} in this organisation. Ask the
        owner of this organisation if you need it.
      </p>
    );
  }
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load {what.toLowerCase()} just now. Refresh the page to try
      again.
    </p>
  );
}

/** A PROVISIONAL rule is not confirmed in writing; the text says so, not only the colour. */
export function RuleStateBadge({ state }: { state: string }) {
  return state === "PROVISIONAL" ? (
    <Badge variant="light-warning">Provisional</Badge>
  ) : (
    <Badge variant="light-success">Confirmed</Badge>
  );
}

export function PayrollSection({
  children,
  id,
  title,
}: {
  children: ReactNode;
  id: string;
  title: string;
}) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 className="text-lg font-semibold" id={id}>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function PayrollList({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <ul aria-label={label} className="divide-border divide-y rounded-lg border">
      {children}
    </ul>
  );
}

export const ROW_CLASS = "flex flex-col gap-1 px-4 py-3 text-sm";

/** Where changes still happen. */
export function PortalNote({ href }: { href?: string | null }) {
  return (
    <p className="text-muted-foreground text-sm">
      Changing these, and confirming tables, stays in the staff portal, which
      checks your access and two-step verification again.
      {href ? (
        <>
          {" "}
          <a
            className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
            href={href}
          >
            Open payroll in the staff portal
          </a>
        </>
      ) : null}
    </p>
  );
}

/** In place of a pay period that could not be read. */
export function PeriodUnavailable({ notGranted }: { notGranted: boolean }) {
  if (notGranted) {
    return (
      <PayrollSection
        id="no-period-heading"
        title="No access to this pay period"
      >
        <p className="text-muted-foreground">
          The pay period is not here, or payroll is not open to you in this
          organisation. Ask the owner of this organisation if you need it.
        </p>
      </PayrollSection>
    );
  }
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load this pay period just now. Refresh the page to try again.
    </p>
  );
}
