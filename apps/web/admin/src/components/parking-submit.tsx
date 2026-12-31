"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

/** Submit button that is off while its form saves, so a second press sends nothing. */
export function ParkingSubmit({ children }: { children: ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button
      className="hover:bg-muted min-h-11 rounded-md border px-3 py-1.5 text-sm disabled:opacity-50"
      disabled={pending}
      type="submit"
    >
      {pending ? "Saving…" : children}
    </button>
  );
}
