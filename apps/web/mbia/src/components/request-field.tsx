import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { RequestField } from "@/lib/request-kinds";
import { dayLimits } from "@/lib/requests";

const INPUT_TYPES = {
  "coming-date": "date",
  email: "email",
  number: "number",
  "past-date": "date",
  tel: "tel",
  text: "text",
  time: "time",
} as const;

const AUTOCOMPLETE: Record<string, string> = {
  name: "name",
  email: "email",
  phone: "tel",
};

interface FieldProps {
  field: RequestField;
  problem?: string;
}

interface ControlProps {
  "aria-describedby"?: string;
  "aria-invalid"?: true;
  "aria-required"?: true;
  id: string;
  name: string;
}

function FieldNotes({ field, problem }: FieldProps) {
  return (
    <>
      {field.hint ? (
        <p className="text-gaa-muted text-sm" id={`request-${field.name}-hint`}>
          {field.hint}
        </p>
      ) : null}
      {problem ? (
        <p
          className="text-gaa-status-cancelled text-sm font-medium"
          id={`request-${field.name}-problem`}
        >
          {problem}
        </p>
      ) : null}
    </>
  );
}

function describedBy({ field, problem }: FieldProps): string | undefined {
  const ids = [
    field.hint && `request-${field.name}-hint`,
    problem && `request-${field.name}-problem`,
  ].filter(Boolean);
  return ids.length > 0 ? ids.join(" ") : undefined;
}

function Optional({ field }: { field: RequestField }) {
  return field.required ? null : (
    <span className="text-gaa-muted font-normal">(optional)</span>
  );
}

function CheckField({ field, problem }: FieldProps) {
  return (
    <fieldset
      aria-describedby={describedBy({ field, problem })}
      className="space-y-1"
    >
      <legend className="text-sm font-medium">{field.label}</legend>
      {field.options?.map((option, index) => (
        <label
          className="flex min-h-11 items-center gap-3 text-base"
          key={option.value}
        >
          <input
            aria-invalid={problem ? true : undefined}
            className="accent-gaa-green size-5 shrink-0"
            id={index === 0 ? `request-${field.name}` : undefined}
            name={field.name}
            type="checkbox"
            value={option.value}
          />
          {option.label}
        </label>
      ))}
      <FieldNotes field={field} problem={problem} />
    </fieldset>
  );
}

function Control({
  control,
  field,
}: {
  control: ControlProps;
  field: RequestField;
}) {
  if (field.type === "textarea") {
    return <Textarea {...control} rows={5} />;
  }
  if (field.type === "select") {
    return (
      <NativeSelect
        {...control}
        className="w-full [&_select]:h-12 [&_select]:bg-white [&_select]:text-[17px]"
        defaultValue=""
      >
        <NativeSelectOption value="">Choose one</NativeSelectOption>
        {field.options?.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    );
  }
  if (field.type === "checks") {
    return null;
  }
  return (
    <Input
      {...control}
      {...dayLimits(field, new Date())}
      autoComplete={AUTOCOMPLETE[field.name] ?? "off"}
      className="h-12 bg-white text-[17px] md:text-[17px]"
      step={field.type === "number" ? 1 : undefined}
      type={INPUT_TYPES[field.type]}
    />
  );
}

/** One question with its label, hint and problem tied to the control. */
export function RequestFieldInput({ field, problem }: FieldProps) {
  if (field.type === "checks") {
    return <CheckField field={field} problem={problem} />;
  }
  const id = `request-${field.name}`;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {field.label} <Optional field={field} />
      </Label>
      <Control
        control={{
          "aria-describedby": describedBy({ field, problem }),
          "aria-invalid": problem ? true : undefined,
          "aria-required": field.required ? true : undefined,
          id,
          name: field.name,
        }}
        field={field}
      />
      <FieldNotes field={field} problem={problem} />
    </div>
  );
}
