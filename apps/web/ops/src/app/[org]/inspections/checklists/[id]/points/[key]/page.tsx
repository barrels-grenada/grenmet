import type { Metadata } from "next";
import { PointPage } from "@/components/inspections/point-page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Point of a checklist" };

export default async function OnePointPage({
  params,
}: {
  params: Promise<{ id: string; key: string; org: string }>;
}) {
  const { id, key, org } = await params;
  return <PointPage id={id} org={org} point={key} />;
}
