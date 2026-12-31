"use client";

import type { OfficeRunView } from "@barrelsgd/api-client";
import { transportListRunBoardQueryKey } from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@barrelsgd/ui/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";
import { handledSince, isOver, runName } from "@/lib/transport/runs";
import { cancelRun, errorMessage, setRunHandler } from "./api";
import { ALARM } from "./run-parts";

const REASON_LENGTH = 200;

/** Who said that they are handling the run, and since when. */
export function HandledLine({ now, run }: { now: number; run: OfficeRunView }) {
  const user = useSessionUser();
  const since = handledSince(run, now);
  if (run.handlerUserId === null || since === null) return null;
  const who =
    run.handlerUserId === user.id
      ? "You are"
      : `${run.handlerName ?? "Somebody without a name"} is`;
  return (
    <p className="font-medium">
      {who} handling this, since {since}.
    </p>
  );
}

/** A late or missed run can be taken on; your own name always comes off. */
export function canHandle(run: OfficeRunView, userId: string): boolean {
  if (isOver(run)) return false;
  return (
    run.standing === "late" ||
    run.standing === "missed" ||
    run.handlerUserId === userId
  );
}

/** Say that you are handling a run, take it over, or take your name off. */
export function HandleRun({
  className,
  run,
}: {
  className?: string;
  run: OfficeRunView;
}) {
  const user = useSessionUser();
  const queryClient = useQueryClient();
  const mine = run.handlerUserId === user.id;
  const mutation = useMutation({
    mutationFn: async () => {
      await setRunHandler({
        handling: !mine,
        // Two people may press together: the API tells the second who has it.
        ...(mine ? {} : { seenHandlerUserId: run.handlerUserId }),
        serviceDate: run.serviceDate,
        tripId: run.tripId,
      });
      // Busy until the board shows it, so nobody presses twice.
      await queryClient.invalidateQueries({
        queryKey: transportListRunBoardQueryKey(),
      });
    },
    onError: (error) => {
      toast.error(errorMessage(error, "That could not be saved. Try again."));
      // Whatever was refused, the board shows how it stands now.
      queryClient.invalidateQueries({
        queryKey: transportListRunBoardQueryKey(),
      });
    },
  });
  let label = "I am handling this";
  if (mine) label = "Stop handling this";
  else if (run.handlerUserId !== null) label = "Take over";
  return (
    <Button
      // Not `disabled`: the button keeps the keyboard's place on the page.
      aria-disabled={mutation.isPending}
      aria-label={`${label}, ${runName(run)}`}
      className={className}
      onClick={() => {
        if (!mutation.isPending) mutation.mutate();
      }}
      type="button"
      variant={
        run.handlerUserId === null && run.driverUserId !== null
          ? "default"
          : "outline"
      }
    >
      {mutation.isPending ? "Saving…" : label}
    </Button>
  );
}

/** Cancel a run, after a question and with a reason. There is no way back. */
export function CancelRun({
  className,
  run,
}: {
  className?: string;
  run: OfficeRunView;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        aria-label={`Cancel this run, ${runName(run)}`}
        className={className}
        onClick={() => setOpen(true)}
        type="button"
        variant="outline"
      >
        Cancel this run
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          {open ? <CancelForm onDone={() => setOpen(false)} run={run} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function CancelForm({
  onDone,
  run,
}: {
  onDone: () => void;
  run: OfficeRunView;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const mutation = useMutation({ mutationFn: cancelRun });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const given = reason.trim();
    if (given === "") {
      setError("Write a reason first.");
      return;
    }
    setError("");
    try {
      const saved = await mutation.mutateAsync({
        reason: given,
        serviceDate: run.serviceDate,
        tripId: run.tripId,
      });
      // The first cancellation counts: the API keeps its reason.
      if (saved.cancelReason === given) {
        toast.success(`${runName(run)} is cancelled`);
      } else {
        toast.warning(
          `${runName(run)} was already cancelled. Riders see: ${saved.cancelReason}`
        );
      }
      onDone();
      queryClient.invalidateQueries({
        queryKey: transportListRunBoardQueryKey(),
      });
    } catch (caught) {
      setError(
        errorMessage(caught, "The run could not be cancelled. Try again.")
      );
    }
  }

  return (
    <form className="space-y-4" noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Cancel this run?</DialogTitle>
        <DialogDescription>
          {runName(run)}, {run.routeName}.
          {run.status === "under_way" ? " This bus is already under way." : ""}
          {run.checkIns > 0 ? ` ${run.checkIns} checked in.` : ""}
        </DialogDescription>
      </DialogHeader>
      <p className="text-sm">
        <strong className="font-semibold">This cannot be undone.</strong> Riders
        and the driver see in their app that the run is cancelled, and your
        reason. Nobody gets a message, so tell the driver yourself.
      </p>
      <Field>
        <FieldLabel htmlFor={`${id}-reason`}>Reason</FieldLabel>
        <Textarea
          aria-describedby={`${id}-hint`}
          aria-invalid={error !== ""}
          id={`${id}-reason`}
          maxLength={REASON_LENGTH}
          onChange={(event) => setReason(event.target.value)}
          required
          value={reason}
        />
        <FieldDescription id={`${id}-hint`}>
          Riders read these words. Name no person and no illness, for example
          "The bus has a fault". At most {REASON_LENGTH} characters.
        </FieldDescription>
      </Field>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button onClick={onDone} type="button" variant="outline">
          Keep the run
        </Button>
        <Button
          className={ALARM}
          disabled={mutation.isPending}
          type="submit"
          variant="outline"
        >
          {mutation.isPending ? "Cancelling…" : "Cancel the run"}
        </Button>
      </DialogFooter>
    </form>
  );
}
