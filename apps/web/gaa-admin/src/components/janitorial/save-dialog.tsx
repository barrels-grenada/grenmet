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
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { ComponentProps, ReactNode } from "react";
import { createContext, use, useState } from "react";
import { toast } from "sonner";
import type { TwoStepProblem } from "@/components/users/superuser-action-error";
import {
  isStepUpRequired,
  STEP_UP_AGAIN_MESSAGE,
  twoStepProblem,
} from "@/components/users/superuser-action-error";
import {
  TWO_STEP_NEEDED,
  TwoStepNotice,
} from "@/components/users/two-step-notice";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import { errorMessage } from "./api";

/**
 * Said as it is. `maybeSaved`: nobody knows whether it was stored, so the page is loaded
 * again.
 */
export class SaveProblem extends Error {
  readonly maybeSaved: boolean;

  constructor(message: string, { maybeSaved = false } = {}) {
    super(message);
    this.name = "SaveProblem";
    this.maybeSaved = maybeSaved;
  }
}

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
  const stepUp = useStepUpRetry(undefined, { offerPasskey: false });
  const locked = mutation.isPending || stepUp.waiting;

  /** Closed while it was sent: the dialog is not there to say it, so a toast does. */
  function say(message: string) {
    if (stepUp.isGone()) toast.error(message);
    else setError(message);
  }

  function sayProblem({ maybeSaved, message }: SaveProblem) {
    say(message);
    if (maybeSaved) router.refresh();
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
      const missing = twoStepProblem(caught);
      if (caught instanceof SaveProblem) sayProblem(caught);
      else if (missing) sayTwoStep(missing);
      else if (!isStepUpRequired(caught)) {
        say(errorMessage(caught, "Could not save. Try again."));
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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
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
        {stepUp.prompt}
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
