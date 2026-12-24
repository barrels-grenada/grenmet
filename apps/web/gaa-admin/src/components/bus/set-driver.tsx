"use client";

import type { OfficeRunView } from "@barrelsgd/api-client";
import {
  transportListRunBoardQueryKey,
  useTransportListDrivers,
} from "@barrelsgd/api-client";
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
import { driverText, leaves, otherRunsOf, runName } from "@/lib/transport/runs";
import { errorMessage, setRunDriver } from "./api";

/** Set or change the driver and the bus of one run. */
export function SetDriver({
  className,
  run,
  runs,
}: {
  className?: string;
  run: OfficeRunView;
  /** The whole board: it tells what else a driver has that day. */
  runs: readonly OfficeRunView[];
}) {
  const [open, setOpen] = useState(false);
  const name = runName(run);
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
              name={name}
              onDone={() => setOpen(false)}
              run={run}
              runs={runs}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function DriverForm({
  name,
  onDone,
  run,
  runs,
}: {
  name: string;
  onDone: () => void;
  run: OfficeRunView;
  runs: readonly OfficeRunView[];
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
  const others = otherRunsOf(driverId, run, runs);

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
      <DriverSelect
        hint={
          others.length > 0
            ? `Also drives ${others
                .map(
                  (other) =>
                    `the ${leaves(other, run.serviceDate)}, Route ${other.routeNumber}`
                )
                .join("; ")}.`
            : null
        }
        id={`${id}-driver`}
        onChange={setDriverId}
        run={run}
        value={driverId}
      />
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

/** Every active driver, asked for when the form opens. */
function DriverSelect({
  hint,
  id,
  onChange,
  run,
  value,
}: {
  hint: string | null;
  id: string;
  onChange: (driverId: string) => void;
  run: OfficeRunView;
  value: string;
}) {
  const list = useTransportListDrivers({
    query: { networkMode: "always", retry: false },
  });
  const drivers = list.data?.drivers ?? [];
  // The run's own driver stays to be chosen, so the bus can still be changed.
  const unlisted =
    run.driverUserId !== null &&
    !drivers.some((driver) => driver.userId === run.driverUserId);
  let state = hint;
  if (list.isPending) state = "Loading the drivers…";
  else if (list.isSuccess && drivers.length === 0) {
    state =
      "Nobody has the driver role yet. Whoever manages accounts can give it.";
  }
  return (
    <Field>
      <FieldLabel htmlFor={id}>Driver</FieldLabel>
      <NativeSelect
        aria-describedby={`${id}-hint`}
        className="w-full"
        id={id}
        onChange={(event) => onChange(event.target.value)}
        required
        value={value}
      >
        <NativeSelectOption value="">Choose a driver</NativeSelectOption>
        {unlisted ? (
          <NativeSelectOption value={run.driverUserId ?? ""}>
            {driverText(run)}
            {list.isSuccess ? " (no longer a driver)" : ""}
          </NativeSelectOption>
        ) : null}
        {drivers.map((driver) => (
          <NativeSelectOption key={driver.userId} value={driver.userId}>
            {[driver.name ?? "Driver without a name", driver.departmentName]
              .filter(Boolean)
              .join(", ")}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <FieldDescription id={`${id}-hint`}>{state}</FieldDescription>
      {list.isError ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p className="text-destructive" role="alert">
            The list of drivers could not be loaded.
          </p>
          <Button
            disabled={list.isFetching}
            onClick={() => list.refetch()}
            type="button"
            variant="outline"
          >
            Load the drivers again
          </Button>
        </div>
      ) : null}
    </Field>
  );
}
