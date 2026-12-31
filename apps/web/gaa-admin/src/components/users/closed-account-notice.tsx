"use client";

import type { UserPublic } from "@barrelsgd/api-client";
import { Alert, AlertDescription } from "@barrelsgd/ui/components/ui/alert";
import { adminConsoleHref } from "@/lib/admin-console-link";

export const RESTORE_CLOSED_LABEL = "Restore closed account";

const DELETED_EMAIL = /^deleted-[^@]*@example\.com$/u;

const WHEN = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeZone: "America/Grenada",
});

/** The owner closed this account; nobody switched it off (#5140). */
export function isClosedByOwner(
  user: Pick<UserPublic, "closed_until" | "is_active">
): boolean {
  return !user.is_active && Boolean(user.closed_until);
}

/**
 * Wiped for good: the API keeps the row under this reserved name and address, which
 * nobody can take, and refuses to switch it on again (`auth/placeholders.py`).
 */
export function isDeletedForGood(
  user: Pick<UserPublic, "email" | "is_active" | "username">
): boolean {
  return (
    !user.is_active &&
    DELETED_EMAIL.test(user.email) &&
    user.username.startsWith("deleted-")
  );
}

/** What a restore sends, so that it is this closing that ends. */
export function restoredClosing(
  user: Pick<UserPublic, "closure_id" | "is_active">
): { restore_closure_id?: string } {
  return !user.is_active && user.closure_id
    ? { restore_closure_id: user.closure_id }
    : {};
}

/**
 * What a restore does, said before it is pressed. A new address and the removal of an
 * authenticator need the Barrels admin console's own step-up, so this links there.
 */
export function ClosedAccountNotice({ user }: { user: UserPublic }) {
  if (!(isClosedByOwner(user) && user.closed_until)) return null;
  const href = adminConsoleHref(window.location.host, `/people/${user.id}`);
  return (
    <Alert>
      <AlertDescription className="flex flex-col gap-2">
        <p>
          <strong>The owner deleted this account.</strong> It is kept until{" "}
          {WHEN.format(new Date(user.closed_until))} and can be restored until
          it is erased.
        </p>
        <p>
          Restoring it opens it again. The old password, passkeys and Google
          sign-in stop working, and the verified phone number is removed. The
          person signs in with a code sent to{" "}
          <span className="break-all">{user.email}</span>, and with their
          authenticator if they use one.
        </p>
        <p>
          Can somebody else read that mailbox, or is the authenticator lost? Do
          not restore it here. Do it{" "}
          {href ? (
            <a className="underline" href={href}>
              in Barrels Admin
            </a>
          ) : (
            "in Barrels Admin, under People"
          )}
          , where you can give a new address.
        </p>
      </AlertDescription>
    </Alert>
  );
}
