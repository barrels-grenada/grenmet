"use client";

import {
  PageOfAccount,
  PerAccount as PerAccountPage,
} from "@barrelsgd/admin-kit/components/per-account";
import { authGetStaffMe } from "@barrelsgd/api-client";
import type { SessionUserPublic } from "@barrelsgd/auth";
import { useSessionUser } from "@barrelsgd/auth";
import type { ReactNode } from "react";
import { nameAccountOfTab } from "@/lib/api";

type Person = Pick<SessionUserPublic, "email" | "full_name" | "id">;

const NOT_ADMITTED = new Set([401, 403]);

/** Whether the server now knows this browser as somebody else, or as nobody. */
async function anotherIsSignedIn(id: string): Promise<boolean> {
  const { data, response } = await authGetStaffMe({ throwOnError: false });
  return data ? data.id !== id : NOT_ADMITTED.has(response.status);
}

/** The person as the question names them, and what somebody else does instead. */
function asked({ email, full_name, id }: Person) {
  const name = full_name || email;
  return {
    account: { id, name },
    notYou: (
      <>
        Not {name}? Ask {name} first. Then press the button, choose Log out of
        all apps in the account menu of the portal and sign in as yourself. That
        signs {name} out everywhere, also on other computers and phones.
      </>
    ),
  };
}

/** The pages of the person who opened the tab, or the question who goes on. */
export function PerAccount({ children }: { children: ReactNode }) {
  const user = useSessionUser();
  // While rendering, so that it is known before any page below makes a call.
  nameAccountOfTab(user.id);
  return (
    <PerAccountPage {...asked(user)} anotherIsSignedIn={anotherIsSignedIn}>
      {children}
    </PerAccountPage>
  );
}

/** Around what a page read on the server for `user`: only in a tab of that person. */
export function PageOf({
  children,
  user,
}: {
  children: ReactNode;
  user: Person;
}) {
  return <PageOfAccount {...asked(user)}>{children}</PageOfAccount>;
}
