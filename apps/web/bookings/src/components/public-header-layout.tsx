import type { ReactNode } from "react";
import { BookingsHeader } from "@/components/bookings-header";

/**
 * Layout for the public routes outside `/[slug]` (sign-in, checkout return,
 * reminder and waitlist links): the shared header above the page. The studio
 * has its own shell and does not use this.
 */
export default function PublicHeaderLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  return (
    <>
      <BookingsHeader className="border-border border-b" />
      {children}
    </>
  );
}
