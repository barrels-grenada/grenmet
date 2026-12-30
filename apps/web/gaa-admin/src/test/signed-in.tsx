import { SessionUserProvider } from "@barrelsgd/auth";
import { render as baseRender } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";

export const ANN = {
  email: "ann@example.com",
  full_name: "Ann Joseph",
  id: "7d517fe0-a25b-4f12-a2b4-eaaed8116010",
  is_active: true,
  is_superuser: false,
};

function SignedIn({ children }: { children: ReactNode }) {
  return <SessionUserProvider user={ANN}>{children}</SessionUserProvider>;
}

/** Renders a part of a page that Ann opened. */
export const render = (ui: ReactElement) =>
  baseRender(ui, { wrapper: SignedIn });
