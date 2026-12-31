import type { Metadata } from "next";
import { PointPage } from "@/components/inspections/point-page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "New point of a checklist" };

export default async function NewPointPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  return <PointPage id={id} org={org} />;
}
