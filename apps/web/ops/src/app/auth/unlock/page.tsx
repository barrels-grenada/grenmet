import { UnlockPage } from "@barrelsgd/admin-kit/components/unlock-page";
import { getSafeLocalReturnTo, loadUnlockPage } from "@barrelsgd/auth/server";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { getAuthConfig } from "@/lib/auth-config";

export const metadata: Metadata = {
  title: "Locked",
  robots: { follow: false, index: false },
};

export const dynamic = "force-dynamic";

interface UnlockProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** A locked session, opened anew: unlock, then go on to `returnTo` (ADR-0086). */
export default async function Unlock({ searchParams }: UnlockProps) {
  const asked = (await searchParams).returnTo;
  const safe = getSafeLocalReturnTo(Array.isArray(asked) ? asked[0] : asked);
  const page = await loadUnlockPage(getAuthConfig(), safe ?? "/");
  if ("redirectTo" in page) redirect(page.redirectTo as Route);
  return (
    <>
      <SkipLink />
      <main id={MAIN_CONTENT_ID} tabIndex={-1}>
        <UnlockPage {...page.form} signOut={{ action: "/auth/logout" }} />
      </main>
    </>
  );
}
