"use client";

import { PerAccount as PerAccountPage } from "@barrelsgd/admin-kit/components/per-account";
import { authGetStaffMe } from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import type { ReactNode } from "react";

const NOT_ADMITTED = new Set([401, 403]);

/** Whether the server now knows this browser as somebody else, or as nobody. */
async function anotherIsSignedIn(id: string): Promise<boolean> {
  const { data, response } = await authGetStaffMe({ throwOnError: false });
  return data ? data.id !== id : NOT_ADMITTED.has(response.status);
}

/** The pages of the person who opened the tab, or the question who goes on. */
export function PerAccount({ children }: { children: ReactNode }) {
  const { email, full_name, id } = useSessionUser();
  const name = full_name || email;
  return (
    <PerAccountPage
      account={{ id, name }}
      anotherIsSignedIn={anotherIsSignedIn}
      notYou={
        <>
          Not {name}? Ask {name} first. Then press the button, choose Not you?
          at the top of the portal and sign in as yourself. That signs {name}{" "}
          out of all staff apps on this computer.
        </>
      }
    >
      {children}
    </PerAccountPage>
  );
}
