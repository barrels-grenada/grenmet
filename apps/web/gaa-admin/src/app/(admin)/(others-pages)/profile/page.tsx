import type { Metadata } from "next";
import { headers } from "next/headers";
import { PageHeader } from "@/components/layout/page-header";
import { StaffDigitalCard } from "@/components/user-profile/StaffDigitalCard";
import UserProfileContent from "@/components/user-profile/UserProfileContent";
import { accountProfileHref } from "@/lib/account-profile-link";
import { env } from "@/lib/env";

export const metadata: Metadata = {
  title: "My GMS profile",
  description: "What GMS holds about you at work: digital ID and employment.",
};

export default async function Profile({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab } = await searchParams;
  const accountHref = accountProfileHref(
    (await headers()).get("host"),
    env.NODE_ENV === "development"
  );
  return (
    <div className="@container flex flex-col gap-6">
      <PageHeader
        description="What GMS holds about you at work."
        title="My GMS profile"
      />

      <StaffDigitalCard />
      <UserProfileContent
        accountHref={accountHref}
        initialTab={
          tab === "signature" || tab === "notifications" ? tab : "employment"
        }
      />
    </div>
  );
}
