import { RAIN_CHANCE_NOT_GIVEN, RAIN_CHANCES } from "@barrelsgd/gms/products";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { useState } from "react";

/**
 * Asked once when a forecast is published with an empty chance of rain. It never
 * holds the forecast back: what stays as it is, is stored as "Not given".
 */
export function RainChanceDialog({
  empty,
  onConfirm,
  onOpenChange,
  open,
  pending,
}: {
  /** The periods without a chance of rain. */
  empty: readonly { key: string; label: string }[];
  onConfirm: (answers: Record<string, string>) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  pending: boolean;
}) {
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const answerOf = (key: string) => chosen[key] ?? RAIN_CHANCE_NOT_GIVEN;
  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent>
        <AlertDialogTitle>No chance of rain entered</AlertDialogTitle>
        <AlertDialogDescription>
          Choose it here, or publish without it. “Not given” is saved with the
          forecast; the public pages leave it out.
        </AlertDialogDescription>
        <div className="space-y-2">
          {empty.map(({ key, label }) => (
            <label
              className="flex items-center justify-between gap-4 text-sm"
              key={key}
            >
              {label}
              <NativeSelect
                disabled={pending}
                onChange={(event) => {
                  const { value } = event.target;
                  setChosen((before) => ({ ...before, [key]: value }));
                }}
                value={answerOf(key)}
              >
                {[RAIN_CHANCE_NOT_GIVEN, ...RAIN_CHANCES].map((option) => (
                  <NativeSelectOption key={option} value={option}>
                    {option}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
          ))}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Back to the form</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={() =>
              onConfirm(
                Object.fromEntries(empty.map(({ key }) => [key, answerOf(key)]))
              )
            }
          >
            Publish forecast
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
