import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { NowView } from "@/components/now-view";
import { Shell } from "@/components/shell";
import { loadPicture } from "@/lib/load-picture";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Now" };

export default async function NowPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const session = await requireSession(`/${org}`);
  const result = await loadPicture(session.accessToken, org);

  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(`/${org}`)}`);
  if (result.kind === "not-found") notFound();

  return (
    <Shell
      email={session.email}
      title={result.kind === "ok" ? `${result.organisationName}, now` : "Now"}
    >
      {result.kind === "ok" ? (
        <NowView initialPicture={result.picture} org={org} />
      ) : (
        <p role="alert">
          {result.kind === "no-access"
            ? "The operations picture is not switched on for this organisation, or your role does not include it."
            : "The operations picture could not be loaded. Try again in a moment."}
        </p>
      )}
    </Shell>
  );
}
