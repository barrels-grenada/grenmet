import {
  AccountPageSkeleton,
  SkeletonSection,
} from "@/components/account-page-skeleton";

export default function Loading() {
  return (
    <AccountPageSkeleton
      current="organisations"
      description="Daily totals for your organisation. Counts only: this never shows what one person did."
      label="the organisation analytics"
      title="Organisation analytics"
    >
      <SkeletonSection rows={3} title="Daily totals" />
    </AccountPageSkeleton>
  );
}
