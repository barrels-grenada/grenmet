"use client";

import type { OfficeRunView } from "@barrelsgd/api-client";
import { transportListRunBoardQueryKey } from "@barrelsgd/api-client";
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
import { Input } from "@barrelsgd/ui/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";
import type { KnownDriver } from "@/lib/transport/runs";
import { driverText, leaves, takesDriver } from "@/lib/transport/runs";
import { errorMessage, setRunDriver } from "./api";

/** Whether the button below can do anything for this run. */
export function canOfferDriver(
  run: OfficeRunView,
  drivers: readonly KnownDriver[],
  now: number
): boolean {
  return drivers.length > 0 && takesDriver(run, now);
}

/** Set or change the driver and the bus of one run. */
export function SetDriver({
  className,
  drivers,
  run,
}: {
  className?: string;
  drivers: readonly KnownDriver[];
  run: OfficeRunView;
}) {
  const [open, setOpen] = useState(false);
  const name = `${leaves(run, run.serviceDate)} run, Route ${run.routeNumber}`;
  const label =
    run.driverUserId === null ? "Set a driver" : "Change driver or bus";
  return (
    <>
      <Button
        aria-label={`${label}, ${name}`}
        className={className}
        onClick={() => setOpen(true)}
        type="button"
        variant={run.driverUserId === null ? "default" : "outline"}
      >
        {label}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          {open ? (
            <DriverForm
              drivers={drivers}
              name={name}
              onDone={() => setOpen(false)}
              run={run}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function DriverForm({
  drivers,
  name,
  onDone,
  run,
}: {
  drivers: readonly KnownDriver[];
  name: string;
  onDone: () => void;
  run: OfficeRunView;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  // What the form opened with: the board goes on refreshing behind it.
  const [before] = useState({ bus: run.busLabel, driver: run.driverUserId });
  const [driverId, setDriverId] = useState(run.driverUserId ?? "");
  const [bus, setBus] = useState(run.busLabel ?? "");
  const [error, setError] = useState("");
  const mutation = useMutation({
    mutationFn: () =>
      setRunDriver({
        busLabel: bus.trim() || null,
        driverUserId: driverId,
        serviceDate: run.serviceDate,
        tripId: run.tripId,
      }),
  });
  const changedMeanwhile =
    before.driver !== run.driverUserId || before.bus !== run.busLabel;
  const others = (
    drivers.find((driver) => driver.id === driverId)?.runs ?? []
  ).filter(
    (other) =>
      other.tripId !== run.tripId || other.serviceDate !== run.serviceDate
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const saved = await mutation.mutateAsync();
      toast.success(
        `${[driverText(saved), saved.busLabel].filter(Boolean).join(", ")} set for the ${name}`
      );
      onDone();
      // Every board that shows this run asks again; none is marked as fresh.
      queryClient.invalidateQueries({
        queryKey: transportListRunBoardQueryKey(),
      });
    } catch (caught) {
      setError(
        errorMessage(caught, "The driver could not be saved. Try again.")
      );
    }
  }

  return (
    <form className="space-y-4" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Driver and bus</DialogTitle>
        <DialogDescription>
          {name}, {run.routeName}.
          {run.driverUserId === null
            ? ""
            : ` ${driverText(run)} loses this run at once when you choose somebody else.`}
        </DialogDescription>
      </DialogHeader>
      <div role="status">
        {changedMeanwhile ? (
          <p className="border-warning rounded-md border px-3 py-2 text-sm">
            Somebody changed this run while you had it open. It is now{" "}
            {[driverText(run), run.busLabel].filter(Boolean).join(", ")}. Saving
            replaces that.
          </p>
        ) : null}
      </div>
      <Field>
        <FieldLabel htmlFor={`${id}-driver`}>Driver</FieldLabel>
        <NativeSelect
          aria-describedby={`${id}-driver-hint`}
          className="w-full"
          id={`${id}-driver`}
          onChange={(event) => setDriverId(event.target.value)}
          required
          value={driverId}
        >
          <NativeSelectOption value="">Choose a driver</NativeSelectOption>
          {drivers.map((driver) => (
            <NativeSelectOption key={driver.id} value={driver.id}>
              {driver.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <FieldDescription id={`${id}-driver-hint`}>
          {others.length > 0
            ? `Also drives ${others
                .map(
                  (other) =>
                    `the ${leaves(other, run.serviceDate)}, Route ${other.routeNumber}`
                )
                .join("; ")}.`
            : "Only drivers who already have a run on this day can be chosen here."}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-bus`}>Bus (optional)</FieldLabel>
        <Input
          aria-describedby={`${id}-bus-hint`}
          autoComplete="off"
          id={`${id}-bus`}
          maxLength={40}
          onChange={(event) => setBus(event.target.value)}
          value={bus}
        />
        <FieldDescription id={`${id}-bus-hint`}>
          What is painted on the bus, for example Bus 4. Riders see it.
        </FieldDescription>
      </Field>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button onClick={onDone} type="button" variant="outline">
          Cancel
        </Button>
        <Button disabled={mutation.isPending} type="submit">
          {mutation.isPending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}
