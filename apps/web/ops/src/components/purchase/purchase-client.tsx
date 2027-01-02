"use client";

import { Toaster } from "@barrelsgd/ui/components/ui/sonner";
import type { ReactNode } from "react";
import { useWriter } from "@/components/writer";
import { startBrowserApi } from "@/lib/browser-api";

/** The two-step prompt sends its code from the browser and reports with a toast. */
export function PurchaseClient({ children }: { readonly children: ReactNode }) {
  const account = useWriter();
  // While rendering, so that it is known before any form below makes a call.
  if (account) startBrowserApi(account);
  return (
    <>
      {children}
      <Toaster position="bottom-right" />
    </>
  );
}
