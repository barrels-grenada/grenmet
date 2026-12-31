"use client";

import type { SessionUserPublic } from "@barrelsgd/auth";
import { SessionUserProvider } from "@barrelsgd/auth";
import { Toaster } from "@barrelsgd/ui/components/ui/sonner";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useState } from "react";
import { startBrowserApi } from "@/lib/browser-api";
import { createQueryClient } from "@/lib/query-client";

/** What the scripts of a service page need: its person, its reads and its messages. */
export function ServiceClient({
  children,
  user,
}: {
  readonly children: ReactNode;
  readonly user: SessionUserPublic;
}) {
  // While rendering, so that it is known before any page below makes a call.
  startBrowserApi(user.id);
  const [queryClient] = useState(createQueryClient);
  return (
    <SessionUserProvider user={user}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      {/* Ops is light only, whatever the device prefers. */}
      <Toaster position="bottom-right" theme="light" />
    </SessionUserProvider>
  );
}
