"use client";

import type { PerAccountProps } from "@barrelsgd/admin-kit/components/per-account";
import { PerAccount } from "@barrelsgd/admin-kit/components/per-account";

/** Whether the server now knows this browser as somebody else, or as nobody. */
async function anotherIsSignedIn(id: string): Promise<boolean> {
  const response = await fetch("/desk/api/account", { cache: "no-store" });
  if (!response.ok) return false;
  const now = (await response.json()) as { id: string | null };
  return now.id !== id;
}

/** The desk of the person who opened the tab (`PerAccount` of the admin kit). */
export function PerDesk(props: Omit<PerAccountProps, "anotherIsSignedIn">) {
  return <PerAccount {...props} anotherIsSignedIn={anotherIsSignedIn} />;
}
