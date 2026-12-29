import type { Metadata } from "next";
import { z } from "zod";
import { SecurityUrlProvider } from "@/components/users/security-url";
import { UsersManager } from "@/components/users/users-manager";
import { getAuthAppUrl } from "@/lib/auth-config";

export const metadata: Metadata = {
  title: "Users",
  description:
    "Manage staff accounts: onboarding, roles, and account access for the Grenada Meteorological Service",
};

export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<{ approve?: string | string[] }>;
}) {
  const { approve } = await searchParams;
  const approvalUserId =
    approve === undefined
      ? undefined
      : (z.uuid().safeParse(approve).data ?? "");
  return (
    <SecurityUrlProvider url={new URL("/security", getAuthAppUrl()).toString()}>
      <UsersManager approvalUserId={approvalUserId} />
    </SecurityUrlProvider>
  );
}
