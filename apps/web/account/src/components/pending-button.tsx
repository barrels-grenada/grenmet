"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { primaryButtonClass } from "@/components/form-styles";

const SMALL =
  "min-h-11 rounded-lg px-4 font-medium text-sm transition disabled:opacity-60 pointer-fine:min-h-9";
const SMALL_MAIN = `${SMALL} bg-primary text-primary-foreground hover:bg-primary/90`;
const SMALL_OTHER = `${SMALL} border border-border text-foreground hover:bg-muted`;

/**
 * A small submit button in a row. Two of them may share one form: only the
 * pressed one says it is busy, and both stop accepting presses.
 */
export function SmallPendingButton({
  children,
  main = false,
  name,
  pendingLabel,
  value,
}: {
  readonly children: ReactNode;
  readonly main?: boolean;
  readonly name?: string;
  readonly pendingLabel: string;
  readonly value?: string;
}) {
  const { data, pending } = useFormStatus();
  const pressed = pending && (!name || data?.get(name) === value);
  return (
    <button
      className={main ? SMALL_MAIN : SMALL_OTHER}
      disabled={pending}
      name={name}
      type="submit"
      value={value}
    >
      {pressed ? pendingLabel : children}
    </button>
  );
}

/** Submit button that disables itself while its parent form action runs. */
export function PendingButton({
  children,
  pendingLabel,
}: {
  readonly children: ReactNode;
  readonly pendingLabel: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      aria-disabled={pending}
      className={primaryButtonClass}
      disabled={pending}
      type="submit"
    >
      {pending ? pendingLabel : children}
    </button>
  );
}
