import type { Metadata } from "next";
import Link from "next/link";
import { PageAge } from "@/components/page-age";
import { TafList } from "@/components/taf-list";
import {
  GuidanceApiError,
  getLatestTafs,
  listMyOrganisations,
} from "@/lib/api";
import { chooseOrganisation, firstParam } from "@/lib/organisations";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "Aviation",
  description: "Latest issued TAF for each aerodrome, as issued by GMS.",
};

export const dynamic = "force-dynamic";

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function AviationPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const session = await requireSession("/aviation");
  const organisations = await listMyOrganisations(session.accessToken);
  const organisation = chooseOrganisation(
    organisations,
    firstParam(params.org)
  );

  if (!organisation) {
    return (
      <Message title="No organisation yet">
        You are not a member of an organisation, so there is nothing to show.
        Ask an organisation owner to invite you.
      </Message>
    );
  }
  if (!organisation.entitled) {
    return (
      <Message title="Access is not enabled yet">
        {organisation.name} does not have GMS Pro yet.{" "}
        <Link
          className="underline underline-offset-4"
          href={`/access?org=${encodeURIComponent(organisation.id)}`}
        >
          See the access request status
        </Link>
        .
      </Message>
    );
  }

  const readAt = Date.now();
  let body: React.ReactNode;
  try {
    const { data } = await getLatestTafs(session.accessToken, organisation.id);
    body = <TafList tafs={data} />;
  } catch (error) {
    if (!(error instanceof GuidanceApiError)) throw error;
    body = (
      <p className="text-destructive text-sm" role="alert">
        The TAFs could not be loaded just now ({error.message}). Try again in a
        moment.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Aviation</h1>
      <p className="text-muted-foreground max-w-2xl text-sm">
        The latest issued TAF for each aerodrome. Drafts and amendments still
        being prepared are never shown.
      </p>
      {body}
      <PageAge readAt={readAt} />
    </div>
  );
}

function Message({
  children,
  title,
}: Readonly<{ children: React.ReactNode; title: string }>) {
  return (
    <section className="space-y-2">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="text-muted-foreground max-w-2xl">{children}</p>
    </section>
  );
}
