"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useEffect, useState } from "react";

/**
 * Puts a value into a field of the form, and the focus on it. With scripts off
 * there is no button; the value stands beside it to be typed over.
 */
export function UseValue({
  children,
  field,
  value,
}: {
  children: string;
  /** The id of the field. */
  field: string;
  value: string;
}) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready ? (
    <Button
      className="h-auto min-h-11"
      onClick={() => {
        const input = document.getElementById(field);
        if (!(input instanceof HTMLInputElement)) return;
        // React must see this as typing, also where it holds the value itself.
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
      }}
      type="button"
      variant="outline"
    >
      {children}
    </Button>
  ) : null;
}
