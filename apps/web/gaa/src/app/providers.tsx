"use client";

import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";

/** Light unless the reader chose dark on this device. */
export function Providers({ children }: { readonly children: ReactNode }) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="light"
      disableTransitionOnChange
      enableSystem={false}
    >
      {children}
    </ThemeProvider>
  );
}
