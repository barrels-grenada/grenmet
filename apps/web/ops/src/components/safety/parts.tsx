import { Input } from "@barrelsgd/ui/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { AskForAccess } from "@/components/ask-for-access";
import type { Refused } from "@/lib/safety/load";

export const LINK =
  "-my-1 inline-block py-1 font-medium underline-offset-4 hover:underline";
export const QUIET_LINK =
  "border-border hover:bg-muted inline-flex min-h-11 items-center rounded-md border px-3 text-sm";

export function Section({
  children,
  id,
  title,
}: {
  children: ReactNode;
  id: string;
  title: string;
}) {
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="border-border scroll-mt-20 space-y-4 border-t pt-6"
      id={id}
    >
      <h2 className="text-lg font-semibold" id={`${id}-title`}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** A form that opens on demand, also with scripts off. */
export function Fold({
  children,
  open,
  title,
}: {
  children: ReactNode;
  open?: boolean;
  title: ReactNode;
}) {
  return (
    <details className="border-border group/fold rounded-md border" open={open}>
      <summary className="hover:bg-muted focus-visible:outline-ring flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-3 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform group-open/fold:rotate-90 motion-reduce:transition-none"
        />
        <span className="min-w-0">{title}</span>
      </summary>
      <div className="border-border border-t p-3 sm:p-4">{children}</div>
    </details>
  );
}

interface TextProps {
  hint?: string;
  id: string;
  label: string;
  max: number;
  name: string;
  required?: boolean;
  /** Says when an empty field is allowed; "optional" by default. */
  unless?: string;
  value?: string | null;
}

export function TextField({
  hint,
  id,
  label,
  max,
  name,
  required,
  rows,
  unless = "optional",
  value,
}: TextProps & { rows?: number }) {
  const common = {
    "aria-describedby": hint ? `${id}-hint` : undefined,
    defaultValue: value ?? "",
    id,
    maxLength: max,
    name,
    required,
  };
  return (
    <div className="space-y-1">
      <label className="block text-sm font-medium" htmlFor={id}>
        {label}
        {required ? null : (
          <span className="text-muted-foreground font-normal"> ({unless})</span>
        )}
      </label>
      {hint ? (
        <p className="text-muted-foreground text-sm" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
      {rows ? (
        <Textarea {...common} className="max-h-96" rows={rows} />
      ) : (
        <Input {...common} className="h-11" />
      )}
    </div>
  );
}

export function DateField({
  id,
  label,
  name,
  required,
  type,
  value,
}: {
  id: string;
  label: string;
  name: string;
  required?: boolean;
  type: "date" | "datetime-local";
  value?: string;
}) {
  return (
    <div className="space-y-1">
      <label className="block text-sm font-medium" htmlFor={id}>
        {label}
        {required ? null : (
          <span className="text-muted-foreground font-normal"> (optional)</span>
        )}
      </label>
      <Input
        className="h-11 w-full sm:w-56"
        defaultValue={value}
        id={id}
        name={name}
        required={required}
        type={type}
      />
    </div>
  );
}

export function SelectField({
  draftStart,
  id,
  label,
  name,
  options,
  required,
  value,
}: {
  draftStart?: boolean;
  id: string;
  label: string;
  name: string;
  options: readonly { id: string; name: string }[];
  required?: boolean;
  value?: string;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <label className="block text-sm font-medium" htmlFor={id}>
        {label}
      </label>
      <NativeSelect
        className="w-full **:data-[slot=native-select]:h-11 sm:min-w-44"
        data-draft-start={draftStart ? "" : undefined}
        defaultValue={value ?? ""}
        id={id}
        name={name}
        required={required}
      >
        {options.map((o) => (
          <NativeSelectOption key={o.id} value={o.id}>
            {o.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </div>
  );
}

/** Text a person wrote, with its line breaks, never wider than the page. */
export function Prose({ children }: { children: string }) {
  return (
    <p className="max-w-prose text-sm wrap-anywhere whitespace-pre-wrap">
      {children}
    </p>
  );
}

const REFUSED: Record<
  Exclude<Refused["kind"], "not-found" | "signed-out">,
  { text: string; title: string }
> = {
  "module-off": {
    title: "Safety is not switched on",
    text: "This organisation does not use the safety module yet. An administrator can ask for it to be switched on.",
  },
  "no-access": {
    title: "You do not have access to safety issues",
    text: "Your role in this organisation does not include them. Ask the safety manager or an administrator for the safety officer role.",
  },
  unavailable: {
    title: "This page could not be loaded",
    text: "The server did not answer. Nothing is lost. Try again in a moment.",
  },
};

/** Why the page has nothing to show, and what the person can do. */
export function RefusedNotice({ kind }: { kind: keyof typeof REFUSED }) {
  const { text, title } = REFUSED[kind];
  return (
    <div className="max-w-prose space-y-1" role="alert">
      <h1 className="text-lg font-semibold">{title}</h1>
      <p className="text-muted-foreground text-sm">{text}</p>
      {kind === "no-access" ? <AskForAccess /> : null}
    </div>
  );
}
