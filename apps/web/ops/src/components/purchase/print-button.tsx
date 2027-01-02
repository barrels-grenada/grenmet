"use client";

import { BUTTON } from "@/components/controls";

export function PrintButton() {
  return (
    <button className={BUTTON} onClick={() => window.print()} type="button">
      Print order
    </button>
  );
}
