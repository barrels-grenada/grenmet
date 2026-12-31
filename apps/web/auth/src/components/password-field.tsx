"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { useState } from "react";
import { inputClass, labelClass } from "@/components/form-styles";
import { MIN_PASSWORD_LENGTH, scorePassword } from "@/lib/password-strength";

interface PasswordFieldProps {
  readonly autoComplete: "current-password" | "new-password";
  readonly id: string;
  /** Lets the form put focus back in the field after a refusal (React 19 ref prop). */
  readonly inputRef?: Ref<HTMLInputElement>;
  readonly label: string;
  /** Extra content beside the label, e.g. a "Forgot password?" link. */
  readonly labelAside?: ReactNode;
  /** The shortest new password this form takes. */
  readonly minLength?: number;
  readonly name: string;
  readonly onChange?: (value: string) => void;
  readonly placeholder?: string;
  readonly readOnly?: boolean;
  /** Show the strength meter; only meaningful for a new password. */
  readonly showStrength?: boolean;
  readonly value?: string;
}

const METER_TONES = [
  "bg-destructive",
  "bg-destructive",
  "bg-warning",
  "bg-info",
  "bg-success",
] as const;

export function PasswordField({
  autoComplete,
  id,
  inputRef,
  label,
  labelAside,
  minLength = MIN_PASSWORD_LENGTH,
  name,
  onChange,
  placeholder,
  readOnly,
  showStrength = false,
  value,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const [internal, setInternal] = useState("");
  const current = value ?? internal;
  const strength = scorePassword(current, minLength);
  const isNew = autoComplete === "new-password";

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className={labelClass} htmlFor={id}>
          {label}
        </label>
        {labelAside}
      </div>
      <div className="relative">
        <input
          aria-describedby={showStrength ? `${id}-strength` : undefined}
          autoComplete={autoComplete}
          className={cn(inputClass, "pr-12")}
          id={id}
          maxLength={128}
          minLength={isNew ? minLength : undefined}
          name={name}
          onChange={(event) => {
            setInternal(event.target.value);
            onChange?.(event.target.value);
          }}
          placeholder={placeholder}
          readOnly={readOnly}
          ref={inputRef}
          required
          type={visible ? "text" : "password"}
          value={current}
        />
        <button
          aria-label="Show password"
          aria-pressed={visible}
          className="text-muted-foreground hover:text-foreground absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg transition"
          onClick={() => setVisible((shown) => !shown)}
          type="button"
        >
          {visible ? (
            <EyeOffIcon aria-hidden="true" className="size-4" />
          ) : (
            <EyeIcon aria-hidden="true" className="size-4" />
          )}
        </button>
      </div>
      {showStrength && current ? (
        <div className="space-y-1" id={`${id}-strength`}>
          <div aria-hidden="true" className="grid grid-cols-4 gap-1">
            {[1, 2, 3, 4].map((step) => (
              <span
                className={cn(
                  "h-1 rounded-full",
                  strength.score >= step
                    ? METER_TONES[strength.score]
                    : "bg-muted"
                )}
                key={step}
              />
            ))}
          </div>
          <p className="text-body-sm text-muted-foreground">
            {strength.score === 0
              ? `Use at least ${minLength} characters.`
              : `Strength: ${strength.label}`}
          </p>
        </div>
      ) : null}
    </div>
  );
}
