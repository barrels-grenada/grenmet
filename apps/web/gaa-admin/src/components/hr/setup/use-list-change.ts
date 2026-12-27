"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { hrApiErrorMessage } from "@/components/hr/api-error";
import {
  isRefusal,
  isStepUpRequired,
  notKnownMessage,
  STEP_UP_AGAIN_MESSAGE,
} from "@/components/users/superuser-action-error";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import { invalidateKeys } from "@/lib/hr-invalidation";
import { reportError } from "@/lib/report-error";
import { isConflict } from "./add-staff-form";
import { JOB_ROLES_KEY } from "./setup-api";

/** One write of this screen: the step-up prompt, the words after it and the new read. */
export function useListChange() {
  const queryClient = useQueryClient();
  const stepUp = useStepUpRetry();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function run(
    change: () => Promise<{ message: string }>,
    what: string,
    afterCode = false
  ) {
    setBusy(true);
    setMessage("");
    try {
      const { message: text } = await change();
      toast.success(`${what}: ${text}`);
      void invalidateKeys(queryClient, [JOB_ROLES_KEY]);
    } catch (error) {
      if (isStepUpRequired(error)) {
        if (afterCode) setMessage(STEP_UP_AGAIN_MESSAGE);
        else stepUp.ask(() => void run(change, what, true));
      } else if (isConflict(error)) {
        // What the page shows is old: the new read replaces a message in the form.
        toast.error(`${what}: ${hrApiErrorMessage(error)}`);
        void invalidateKeys(queryClient, [JOB_ROLES_KEY]);
      } else if (isRefusal(error)) setMessage(hrApiErrorMessage(error));
      else {
        reportError(error, "job-roles-save");
        setMessage(notKnownMessage("this was saved", "this list"));
        void invalidateKeys(queryClient, [JOB_ROLES_KEY]);
      }
    } finally {
      setBusy(false);
    }
  }
  return {
    locked: busy || stepUp.waiting,
    message,
    prompt: stepUp.prompt,
    run,
  };
}
