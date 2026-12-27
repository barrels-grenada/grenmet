import { notFound } from "next/navigation";
import { NoticeList } from "@/components/notice-list";
import { PageHeader } from "@/components/page-header";
import { getNotices } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";
import { shown } from "@/lib/shown";
import { CONTACT } from "@/lib/site";

const title = "Tenders and notices";
const lead =
  "Invitations to tender and public notices from the Authority. Dates and times are local time in Grenada.";

export const metadata = pageMetadata({
  title,
  description: lead,
  path: "/tenders",
});

export default function TendersPage() {
  if (!shown.tenders) {
    notFound();
  }
  return (
    <>
      <PageHeader lead={lead} title={title} />
      <div className="mx-auto max-w-7xl px-4 py-10 lg:px-8 lg:py-16">
        <NoticeList contactEmail={CONTACT.email} notices={getNotices()} />
      </div>
    </>
  );
}
