import type { ReactNode } from "react";
import type { SetupFormState } from "@/lib/setup-form-state";

export const SELECT_CLASS =
  "border-input bg-background block min-h-11 w-full rounded-md border px-3";

export function SetupMessage({ state }: { state: SetupFormState }) {
  if (!state.message) {
    return null;
  }
  return (
    <p role={state.status === "error" ? "alert" : "status"}>{state.message}</p>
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
