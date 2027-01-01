"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Checkbox } from "@barrelsgd/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@barrelsgd/ui/components/ui/dialog";
import type { TwoStepProblem } from "@barrelsgd/ui/lib/two-step-refusal";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { ComponentProps, ReactNode } from "react";
import { createContext, use, useRef, useState } from "react";
import { toast } from "sonner";
import {
  STEP_UP_AGAIN_MESSAGE,
  TWO_STEP_NEEDED,
} from "@/components/users/superuser-action-error";
import { TwoStepNotice } from "@/components/users/two-step-notice";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import { saveFailure } from "./save-failure";

const LockedContext = createContext(false);

/**
 * The checkbox to use in a `SaveDialog`. Ours is not a native form control, so the
 * locked `<fieldset>` around the fields does not lock it.
 */
export function DialogCheckbox({
  disabled,
  ...props
}: ComponentProps<typeof Checkbox>) {
  const locked = use(LockedContext);
  return <Checkbox {...props} disabled={locked || disabled} />;
}

/**
 * A dialog form that saves through `save`, then refreshes server data. When the API
 * asks for a recent code, the form locks and `save` runs again after it. So a `save`
 * sends one request: after the first of two, the second can fail with half stored.
 */
export function SaveDialog({
  children,
  description,
  onClose,
  save,
  submitLabel,
  success,
  title,
}: {
  children: ReactNode;
  description?: string;
  onClose: () => void;
  save: () => Promise<unknown>;
  submitLabel: string;
  success: string;
  title: string;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [twoStep, setTwoStep] = useState<TwoStepProblem | null>(null);
  const mutation = useMutation({ mutationFn: save });
  const dialog = useRef<HTMLDivElement>(null);
  const stepUp = useStepUpRetry(dialog, { offerPasskey: false });
  const locked = mutation.isPending || stepUp.waiting;
  const rememberFocus = useKeepFocus(locked, dialog);

  /** Closed while it was sent: the dialog is not there to say it, so a toast does. */
  function say(message: string) {
    if (stepUp.isGone()) toast.error(message);
    else setError(message);
  }

  function sayTwoStep(problem: TwoStepProblem) {
    if (stepUp.isGone()) toast.error(TWO_STEP_NEEDED[problem]);
    else setTwoStep(problem);
  }

  async function submit(afterCode = false) {
    setError("");
    setTwoStep(null);
    try {
      await mutation.mutateAsync();
      toast.success(success);
      // Closed while it was sent: another dialog can be open by now.
      if (!stepUp.isGone()) onClose();
      router.refresh();
    } catch (caught) {
      const failure = saveFailure(caught, {
        fallback: "Could not save. Try again.",
        what: `“${title}” was saved`,
      });
      if (failure.kind === "two-step") sayTwoStep(failure.problem);
      else if (failure.kind === "message") {
        say(failure.message);
        if (failure.maybeSaved) router.refresh();
      } else if (afterCode) say(STEP_UP_AGAIN_MESSAGE);
      else stepUp.ask(() => void submit(true));
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent
        className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto wrap-anywhere sm:max-w-lg any-pointer-coarse:[&_:is(button,input:not([type=checkbox],[type=radio]),select)]:min-h-11 [&_[data-slot=dialog-header]]:pr-10 any-pointer-coarse:[&_button]:min-w-11"
        ref={dialog}
      >
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            rememberFocus();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? (
              <DialogDescription>{description}</DialogDescription>
            ) : null}
          </DialogHeader>
          <fieldset className="min-w-0 space-y-4" disabled={locked}>
            <LockedContext value={locked}>{children}</LockedContext>
          </fieldset>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          {twoStep ? <TwoStepNotice problem={twoStep} /> : null}
          <DialogFooter>
            <Button onClick={onClose} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={locked} type="submit">
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
        {/* A form of its own, so it sits beside that one, not inside it. */}
        {stepUp.waiting ? <div className="pt-4">{stepUp.prompt}</div> : null}
      </DialogContent>
    </Dialog>
  );
}

export function ActiveCheckbox({
  checked,
  id,
  onChange,
}: {
  checked: boolean;
  id: string;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm" htmlFor={id}>
      <DialogCheckbox
        checked={checked}
        id={id}
        onCheckedChange={(value) => onChange(Boolean(value))}
      />
      Active
    </label>
  );
}
