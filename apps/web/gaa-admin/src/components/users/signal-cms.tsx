"use client";

import type { UserPublic } from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { createContext, use } from "react";
import { CmsAccessControl } from "./cms-access-control";

const SignalCmsContext = createContext(false);

/**
 * Whether Grenada Signal's content is switched on; set by the server page.
 * Manage shows the access to it only then, because the API refuses it before.
 */
export function SignalCmsProvider({
  children,
  isOn,
}: {
  children: ReactNode;
  isOn: boolean;
}) {
  return <SignalCmsContext value={isOn}>{children}</SignalCmsContext>;
}

export function useSignalCms(): boolean {
  return use(SignalCmsContext);
}

/** The access to Signal's content in Manage, only while that content is open. */
export function SignalCmsAccess({
  open,
  user,
}: {
  open: boolean;
  user: UserPublic;
}) {
  return useSignalCms() ? (
    <CmsAccessControl office="signal" open={open} user={user} />
  ) : null;
}
