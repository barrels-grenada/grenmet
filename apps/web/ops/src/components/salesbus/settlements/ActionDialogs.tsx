"use client";

import type { LocationPublic, RequisitionPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@barrelsgd/ui/components/ui/dialog";
import { Field, FieldLabel } from "@barrelsgd/ui/components/ui/field";
import { Input } from "@barrelsgd/ui/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useId, useState } from "react";
import {
  approveRequisition,
  deliverRequisition,
  rejectRequisition,
} from "../api";
import { useCutNotice, useSave } from "../use-save";

interface DialogProps {
  onClose: () => void;
  requisition: RequisitionPublic;
}

const useAction = (onClose: () => void, success: string, check: string) =>
  useSave({ check, failure: "Action failed", onClose, success });

function Shell({
  children,
  description,
  onClose,
  title,
}: {
  children: React.ReactNode;
  description: string;
  onClose: () => void;
  title: string;
}) {
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto wrap-anywhere sm:max-w-lg pointer-coarse:[&_:is(button,input,select)]:min-h-11 pointer-coarse:[&_button]:min-w-11">
        <DialogHeader className="pr-10">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function Footer({
  error,
  label,
  onClose,
  pending,
}: {
  error: string;
  label: string;
  onClose: () => void;
  pending: boolean;
}) {
  return (
    <>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button onClick={onClose} type="button" variant="outline">
          Close
        </Button>
        <Button disabled={pending} type="submit">
          {label}
        </Button>
      </DialogFooter>
    </>
  );
}

export function ApproveDialog({ onClose, requisition }: DialogProps) {
  const id = useId();
  const [quantities, setQuantities] = useState<Record<string, string>>(
    Object.fromEntries(
      requisition.lines.map((line) => [
        line.id,
        String(line.requested_quantity),
      ])
    )
  );
  const [note, setNote] = useState("");
  const cut = useCutNotice(500);
  const { close, error, pending, save } = useAction(
    onClose,
    "Requisition approved",
    "the requisition"
  );

  return (
    <Shell
      description="Lower a quantity to approve less than was asked for."
      onClose={close}
      title={`Approve ${requisition.reference}`}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          // save() shows its own errors in the dialog.
          void save(() =>
            approveRequisition(requisition.id, {
              lines: requisition.lines.map((line) => ({
                line_id: line.id,
                approved_quantity: Number(quantities[line.id]),
              })),
              note: note.trim() || null,
            })
          );
        }}
      >
        {requisition.lines.map((line) => (
          <Field key={line.id}>
            <FieldLabel htmlFor={`${id}-${line.id}`}>
              {line.item_name} (asked {line.requested_quantity} {line.unit})
            </FieldLabel>
            <Input
              id={`${id}-${line.id}`}
              inputMode="numeric"
              max={line.requested_quantity}
              min={0}
              onChange={(e) =>
                setQuantities({ ...quantities, [line.id]: e.target.value })
              }
              required
              type="number"
              value={quantities[line.id]}
            />
          </Field>
        ))}
        <Field>
          <FieldLabel htmlFor={`${id}-note`}>Note (optional)</FieldLabel>
          <Textarea
            id={`${id}-note`}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            onInput={cut.onInput}
            onPaste={cut.onPaste}
            rows={2}
            value={note}
          />
          {cut.notice}
        </Field>
        <Footer
          error={error}
          label="Approve"
          onClose={close}
          pending={pending}
        />
      </form>
    </Shell>
  );
}

export function RejectDialog({ onClose, requisition }: DialogProps) {
  const id = useId();
  const [note, setNote] = useState("");
  const cut = useCutNotice(500);
  const { close, error, pending, save } = useAction(
    onClose,
    "Requisition rejected",
    "the requisition"
  );

  return (
    <Shell
      description="The requester sees your reason."
      onClose={close}
      title={`Reject ${requisition.reference}`}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          // save() shows its own errors in the dialog.
          void save(() => rejectRequisition(requisition.id, { note }));
        }}
      >
        <Field>
          <FieldLabel htmlFor={`${id}-note`}>Reason</FieldLabel>
          <Textarea
            id={`${id}-note`}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            onInput={cut.onInput}
            onPaste={cut.onPaste}
            required
            rows={3}
            value={note}
          />
          {cut.notice}
        </Field>
        <Footer
          error={error}
          label="Reject"
          onClose={close}
          pending={pending}
        />
      </form>
    </Shell>
  );
}

export function DeliverDialog({
  locations,
  onClose,
  requisition,
}: DialogProps & { locations: LocationPublic[] }) {
  const id = useId();
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  // The amounts sent before must still fit the form when it is sent once more.
  const [opened] = useState(requisition);
  const active = locations.filter((location) => location.is_active);
  const outstanding = (line: RequisitionPublic["lines"][number]) =>
    (line.approved_quantity ?? 0) - line.delivered_quantity;
  const toGo = (lineId: string) => {
    const now = requisition.lines.find((line) => line.id === lineId);
    return now ? outstanding(now) : 0;
  };
  const [locationId, setLocationId] = useState(active[0]?.id ?? "");
  const [quantities, setQuantities] = useState<Record<string, string>>(
    Object.fromEntries(
      opened.lines.map((line) => [line.id, String(outstanding(line))])
    )
  );
  const [note, setNote] = useState("");
  // The stock record holds 500 characters, with the requisition number in front.
  const cut = useCutNotice(400);
  const { close, error, pending, save } = useAction(
    onClose,
    "Delivery recorded",
    "the stock"
  );

  return (
    <Shell
      description="Stock is taken from the chosen location. Deliver part now and the rest later if you need to."
      onClose={close}
      title={`Deliver ${requisition.reference}`}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          // save() shows its own errors in the dialog.
          void save(() =>
            deliverRequisition(
              requisition.id,
              {
                location_id: locationId,
                lines: opened.lines
                  .filter((line) => Number(quantities[line.id]) > 0)
                  .map((line) => ({
                    line_id: line.id,
                    quantity: Number(quantities[line.id]),
                  })),
                note: note.trim() || null,
              },
              idempotencyKey
            )
          );
        }}
      >
        <Field>
          <FieldLabel htmlFor={`${id}-location`}>From</FieldLabel>
          <NativeSelect
            id={`${id}-location`}
            onChange={(e) => setLocationId(e.target.value)}
            required
            value={locationId}
          >
            {active.map((location) => (
              <NativeSelectOption key={location.id} value={location.id}>
                {location.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {opened.lines
          .filter((line) => outstanding(line) > 0)
          .map((line) => (
            <Field key={line.id}>
              <FieldLabel htmlFor={`${id}-${line.id}`}>
                {line.item_name} ({toGo(line.id)} {line.unit} to go)
              </FieldLabel>
              <Input
                id={`${id}-${line.id}`}
                inputMode="numeric"
                max={outstanding(line)}
                min={0}
                onChange={(e) =>
                  setQuantities({ ...quantities, [line.id]: e.target.value })
                }
                required
                type="number"
                value={quantities[line.id]}
              />
            </Field>
          ))}
        <Field>
          <FieldLabel htmlFor={`${id}-note`}>Note (optional)</FieldLabel>
          <Input
            id={`${id}-note`}
            maxLength={400}
            onChange={(e) => setNote(e.target.value)}
            onInput={cut.onInput}
            onPaste={cut.onPaste}
            value={note}
          />
          {cut.notice}
        </Field>
        <Footer
          error={error}
          label="Record delivery"
          onClose={close}
          pending={pending || active.length === 0}
        />
      </form>
    </Shell>
  );
}
