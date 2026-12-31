import type { ReactNode } from "react";
import { DoneMessage } from "@/components/done-message";
import type { SetupFormState } from "@/lib/setup-form-state";

export const SELECT_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3 text-base sm:text-sm";

/**
 * What a form acts on. Sent as fields and checked again by the action: a form
 * whose action is bound to its values gets no answer with scripts off.
 */
export function HiddenFields({ values }: { values: Record<string, string> }) {
  return Object.entries(values).map(([name, value]) => (
    <input key={name} name={name} type="hidden" value={value} />
  ));
}

export function SetupMessage({ state }: { state: SetupFormState }) {
  if (!state.message) {
    return null;
  }
  return state.status === "error" ? (
    <p role="alert">{state.message}</p>
  ) : (
    <DoneMessage>{state.message}</DoneMessage>
  );
}

export function CheckboxField({
  children,
  defaultChecked,
  id,
  name,
}: {
  children: ReactNode;
  defaultChecked?: boolean;
  id: string;
  name: string;
}) {
  return (
    <label className="flex min-h-11 items-center gap-2" htmlFor={id}>
      <input
        defaultChecked={defaultChecked}
        id={id}
        name={name}
        type="checkbox"
      />
      {children}
    </label>
  );
}

/**
 * The fields of a form, locked while it is signed and sent: the page moves on afterwards,
 * and what was typed meanwhile would be gone without a word. The buttons stay outside, so
 * that the one that was pressed keeps the focus.
 */
export function FormFields({
  children,
  sending,
}: {
  children: ReactNode;
  sending: boolean;
}) {
  return (
    <fieldset className="contents" disabled={sending}>
      {children}
    </fieldset>
  );
}
