"use client";

import type { ItemPublic, LocationPublic } from "@barrelsgd/api-client";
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
import { useId, useState } from "react";
import { createItem, createLocation, recordStockMovement } from "../api";
import { useCutNotice, useSave } from "../use-save";

function FormError({ message }: { message: string }) {
  return message ? (
    <p className="text-destructive text-sm" role="alert">
      {message}
    </p>
  ) : null;
}

export function AddItemDialog({
  categories,
  defaultCategory,
  onClose,
}: {
  categories: string[];
  defaultCategory: string;
  onClose: () => void;
}) {
  const id = useId();
  const [form, setForm] = useState({
    sku: "",
    name: "",
    category: defaultCategory,
    unit: "each",
  });
  const { close, error, pending, save } = useSave({
    check: "the items",
    failure: "Could not add the item",
    onClose,
    success: "Item added",
  });

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) close();
      }}
      open
    >
      <DialogContent className={`${STOCK_DIALOG} sm:max-w-lg`}>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            // save() shows its own errors in the dialog.
            void save(() => createItem(form));
          }}
        >
          <DialogHeader>
            <DialogTitle>Add item</DialogTitle>
            <DialogDescription>
              New items start with no stock; record a receipt to add some.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
            <Input
              id={`${id}-name`}
              maxLength={200}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
              value={form.name}
            />
          </Field>
          <div className="flex flex-wrap gap-3">
            <Field className="w-40">
              <FieldLabel htmlFor={`${id}-sku`}>SKU</FieldLabel>
              <Input
                id={`${id}-sku`}
                maxLength={60}
                onChange={(e) => setForm({ ...form, sku: e.target.value })}
                required
                value={form.sku}
              />
            </Field>
            <Field className="w-32">
              <FieldLabel htmlFor={`${id}-unit`}>Unit</FieldLabel>
              <Input
                id={`${id}-unit`}
                maxLength={30}
                onChange={(e) => setForm({ ...form, unit: e.target.value })}
                required
                value={form.unit}
              />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor={`${id}-category`}>Category</FieldLabel>
            <Input
              id={`${id}-category`}
              list={`${id}-categories`}
              maxLength={100}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              required
              value={form.category}
            />
            <datalist id={`${id}-categories`}>
              {categories.map((category) => (
                <option key={category} value={category} />
              ))}
            </datalist>
          </Field>
          <FormError message={error} />
          <DialogFooter>
            <Button onClick={close} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={pending} type="submit">
              Add item
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const STOCK_DIALOG =
  "max-h-[calc(100dvh-2rem)] overflow-y-auto wrap-anywhere [&_[data-slot=dialog-header]]:pr-10 pointer-coarse:[&_:is(button,input,select)]:min-h-11 pointer-coarse:[&_button]:min-w-11";

const MOVEMENTS = [
  { value: "RECEIPT", label: "Receive stock" },
  { value: "ISSUE", label: "Issue (write off)" },
  { value: "ADJUSTMENT", label: "Stock count (set level)" },
] as const;

export function StockDialog({
  item,
  locations,
  onClose,
}: {
  item: ItemPublic;
  locations: LocationPublic[];
  onClose: () => void;
}) {
  const id = useId();
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const reason = useCutNotice(500);
  const active = locations.filter((location) => location.is_active);
  const [form, setForm] = useState({
    kind: "RECEIPT" as (typeof MOVEMENTS)[number]["value"],
    location_id: active[0]?.id ?? "",
    quantity: "",
    reason: "",
  });
  const { close, error, pending, save } = useSave({
    check: "the stock",
    failure: "Could not update the stock",
    onClose,
    success: "Stock updated",
  });

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) close();
      }}
      open
    >
      <DialogContent className={`${STOCK_DIALOG} sm:max-w-lg`}>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            // save() shows its own errors in the dialog.
            void save(() =>
              recordStockMovement(
                {
                  item_id: item.id,
                  kind: form.kind,
                  location_id: form.location_id,
                  quantity: Number(form.quantity),
                  reason: form.reason.trim() || null,
                },
                idempotencyKey
              )
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>{item.name}</DialogTitle>
            <DialogDescription>
              {item.sku} • {item.on_hand} {item.unit} in stock
            </DialogDescription>
          </DialogHeader>
          {active.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              Add a store location first.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-3">
                <Field>
                  <FieldLabel htmlFor={`${id}-kind`}>Action</FieldLabel>
                  <NativeSelect
                    id={`${id}-kind`}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        kind: e.target.value as typeof form.kind,
                      })
                    }
                    value={form.kind}
                  >
                    {MOVEMENTS.map((movement) => (
                      <NativeSelectOption
                        key={movement.value}
                        value={movement.value}
                      >
                        {movement.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-location`}>Location</FieldLabel>
                  <NativeSelect
                    id={`${id}-location`}
                    onChange={(e) =>
                      setForm({ ...form, location_id: e.target.value })
                    }
                    value={form.location_id}
                  >
                    {active.map((location) => (
                      <NativeSelectOption key={location.id} value={location.id}>
                        {location.name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field className="w-32">
                  <FieldLabel htmlFor={`${id}-quantity`}>
                    {form.kind === "ADJUSTMENT" ? "Counted" : "Quantity"}
                  </FieldLabel>
                  <Input
                    id={`${id}-quantity`}
                    inputMode="numeric"
                    max={1_000_000}
                    min={0}
                    onChange={(e) =>
                      setForm({ ...form, quantity: e.target.value })
                    }
                    required
                    type="number"
                    value={form.quantity}
                  />
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor={`${id}-reason`}>
                  Reason{form.kind === "RECEIPT" ? " (optional)" : ""}
                </FieldLabel>
                <Input
                  id={`${id}-reason`}
                  maxLength={500}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                  onPaste={reason.onPaste}
                  placeholder="e.g. Delivery note 4411, annual stock count"
                  required={form.kind !== "RECEIPT"}
                  value={form.reason}
                />
                {reason.notice}
              </Field>
            </>
          )}
          <FormError message={error} />
          <DialogFooter>
            <Button onClick={close} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={pending || active.length === 0} type="submit">
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AddLocationDialog({ onClose }: { onClose: () => void }) {
  const id = useId();
  const [form, setForm] = useState({ code: "", name: "" });
  const { close, error, pending, save } = useSave({
    check: "the locations",
    failure: "Could not add the location",
    onClose,
    success: "Store location added",
  });

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) close();
      }}
      open
    >
      <DialogContent className={`${STOCK_DIALOG} sm:max-w-md`}>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            // save() shows its own errors in the dialog.
            void save(() => createLocation(form));
          }}
        >
          <DialogHeader>
            <DialogTitle>Add store location</DialogTitle>
            <DialogDescription>
              A store room that holds stock, such as the main store.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
            <Input
              id={`${id}-name`}
              maxLength={150}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
              value={form.name}
            />
          </Field>
          <Field className="w-40">
            <FieldLabel htmlFor={`${id}-code`}>Code</FieldLabel>
            <Input
              id={`${id}-code`}
              maxLength={40}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
              required
              value={form.code}
            />
          </Field>
          <FormError message={error} />
          <DialogFooter>
            <Button onClick={close} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={pending} type="submit">
              Add location
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
