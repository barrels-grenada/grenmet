import type { ReactNode } from "react";
import { PageAccountProvider } from "@/components/page-account";

/** The account that a page under test was opened for. */
export const ANN = "11111111-1111-4111-8111-111111111111";

/** Render options: the component stands on an account page of Ann. */
export const onAnnsPage = {
  wrapper: ({ children }: { children: ReactNode }) => (
    <PageAccountProvider account={ANN}>{children}</PageAccountProvider>
  ),
};
