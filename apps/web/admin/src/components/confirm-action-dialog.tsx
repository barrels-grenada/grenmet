"use client";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { FormEvent, ReactNode } from "react";
import { useState, useTransition } from "react";

// 44 px touch targets on coarse pointers for every button in the dialog.
const COARSE_TARGET = "pointer-coarse:min-h-11";

/**
 * The console's shared confirmation for destructive or recorded actions
 * (docs/design/admin.md: destructive actions confirm first). The trigger opens a
 * dialog that says what changes. Confirm runs the server action with `fields`
 * as form data, then closes the dialog whether it worked or not: the action
 * revalidates the same page, so this component stays mounted and must not stay
 * open over the result. Cancel changes nothing. While the action runs the dialog
 * cannot be closed: closed early, it would hide what the action still has to say.
 */
export function ConfirmActionDialog({
  action,
  cancelLabel = "Keep it",
  className,
  confirmLabel,
  description,
  destructive = true,
  fields,
  onClosed,
  onOpened,
  title,
  triggerAriaLabel,
  triggerLabel,
}: {
  action: (formData: FormData) => void | Promise<void>;
  cancelLabel?: string;
  /** Extra classes for the trigger and the confirm button (e.g. touch sizing). */
  className?: string;
  confirmLabel: string;
  /** Phrasing content only: it stands in a paragraph. */
  description: ReactNode;
  /** Destructive styling for removals; a reversible change uses the plain style. */
  destructive?: boolean;
  fields: Record<string, string>;
  /** Runs once the dialog has closed and let go of the focus. */
  onClosed?: () => void;
  /** Runs when the trigger opens the dialog. */
  onOpened?: () => void;
  title: string;
  /** The trigger's full name where rows repeat one label; start it with that label. */
  triggerAriaLabel?: string;
  triggerLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(async () => {
      try {
        await action(data);
      } finally {
        // Redirects and revalidation both leave this mounted; close either way.
        setOpen(false);
      }
    });
  }

  return (
    <AlertDialog
      onOpenChange={(next) => {
        // Cancel, Escape and a press outside: none of them stops the request.
        if (!next && pending) return;
        setOpen(next);
        if (next) onOpened?.();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed?.();
      }}
      open={open}
    >
      <AlertDialogTrigger
        render={
          <Button
            aria-label={triggerAriaLabel}
            className={cn(
              destructive && "border-destructive/40 text-destructive",
              COARSE_TARGET,
              className
            )}
            size="sm"
            type="button"
            variant="outline"
          />
        }
      >
        {triggerLabel}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{title}</AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <form onSubmit={confirm}>
          {Object.entries(fields).map(([name, value]) => (
            <input key={name} name={name} type="hidden" value={value} />
          ))}
          <AlertDialogFooter>
            <AlertDialogCancel className={COARSE_TARGET} disabled={pending}>
              {cancelLabel}
            </AlertDialogCancel>
            <Button
              className={cn(COARSE_TARGET, className)}
              disabled={pending}
              type="submit"
              variant={destructive ? "destructive" : "default"}
            >
              {confirmLabel}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
