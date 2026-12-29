import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RequestForm } from "@/components/request-form";
import { SectionHero } from "@/components/section-hero";
import { REQUEST_FORMS, requestFormBySlug } from "@/lib/request-kinds";

export const dynamicParams = false;

export function generateStaticParams() {
  return REQUEST_FORMS.map((form) => ({ kind: form.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ kind: string }>;
}): Promise<Metadata> {
  const form = requestFormBySlug((await params).kind);
  if (!form) {
    return {};
  }
  return {
    title: form.title,
    description: form.dek,
    alternates: { canonical: `/requests/${form.slug}` },
    // The page is built whether or not the airport has opened this form.
    robots: { index: false },
  };
}

export default async function RequestKindPage({
  params,
}: {
  params: Promise<{ kind: string }>;
}) {
  const form = requestFormBySlug((await params).kind);
  if (!form) {
    notFound();
  }
  return (
    <>
      <SectionHero
        dek={form.dek}
        eyebrow="Requests"
        eyebrowHref="/requests"
        title={form.title}
      />
      <div className="mx-auto max-w-[80rem] px-5 py-12 lg:py-20 [&>*]:max-w-2xl">
        <RequestForm slug={form.slug} />
      </div>
    </>
  );
}
