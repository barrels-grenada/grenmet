"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";

/** Opens the browser's own print window, which also saves a PDF. */
export function PrintButton() {
  return (
    <Button
      className="min-h-11"
      onClick={() => window.print()}
      type="button"
      variant="outline"
    >
      Print or save as PDF
    </Button>
  );
}
