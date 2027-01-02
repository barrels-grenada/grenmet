"use client";

import { useRef, useState } from "react";
import { BUTTON, FIELD, LINK } from "@/components/controls";
import { KeptForm } from "@/components/kept-form";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import type { Again } from "@/lib/actions";
import { UNKNOWN_ORDER, UNKNOWN_POLICY } from "@/lib/purchase/pages";
import { Facts } from "./shared-facts";

export function PurchaseActionForm({
  action,
  back,
  label,
  once,
  policy,
  disabled,
  children,
  onRestore,
}: {
  action: string;
  back: string;
  label: string;
  once?: string;
  policy?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
  onRestore?: (form: HTMLFormElement) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const stepUp = useStepUpRetry(button);
  const [current, setCurrent] = useState<Again>();
  const [compare, setCompare] = useState(false);
  return (
    <>
      <KeptForm
        action={action}
        className="max-w-3xl space-y-3"
        comesBack
        once={once}
        onDraftRestore={onRestore}
        onStepUp={stepUp.ask}
        onUnknown={policy ? () => setCompare(true) : undefined}
        overtaken={setCurrent}
        paused={stepUp.waiting}
        uncertain={policy ? UNKNOWN_POLICY : UNKNOWN_ORDER}
        uncertainRead={back}
      >
        {children}
        {current?.now ? (
          <section
            aria-label="Current order"
            className="space-y-3 rounded-md border p-4"
          >
            <h3 className="font-semibold">What it says now</h3>
            <Facts rows={current.now} />
          </section>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button
            className={`${BUTTON} disabled:opacity-50`}
            disabled={Boolean(disabled || current || compare)}
            ref={button}
            type="submit"
          >
            {label}
          </button>
          {current ? (
            <a className={LINK} href={back} rel="noopener" target="_blank">
              Read current {policy ? "levels" : "order"}
            </a>
          ) : null}
        </div>
      </KeptForm>
      {stepUp.prompt}
    </>
  );
}

export function Reason() {
  return (
    <label className="block">
      Reason
      <textarea className={FIELD} maxLength={200} name="reason" required />
    </label>
  );
}
