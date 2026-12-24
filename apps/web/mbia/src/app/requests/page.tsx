import type { Metadata } from "next";
import { RequestList } from "@/components/request-list";
import { RequestStatus } from "@/components/request-status";
import { SectionHero } from "@/components/section-hero";

export const metadata: Metadata = {
  title: "Requests",
  description:
    "Send the airport a request online, or look up the state of one you sent.",
  alternates: { canonical: "/requests" },
};

export default function RequestsPage() {
  return (
    <>
      <SectionHero
        dek="Choose a form below. You get a reference number, and with it you can look up the state of your request."
        eyebrow="Grenada Airports Authority"
        title="Requests"
      />
      <div className="mx-auto max-w-7xl space-y-14 px-4 py-14 lg:px-8">
        <section>
          <h2 className="font-display text-gaa-navy mb-6 text-2xl font-semibold">
            Send a request
          </h2>
          <RequestList />
        </section>
        <section
          className="border-gaa-rule max-w-xl scroll-mt-28 rounded-2xl border bg-white p-6"
          id="look-up"
        >
          <h2 className="font-display text-gaa-navy mb-5 text-2xl font-semibold">
            Look up a request
          </h2>
          <RequestStatus />
        </section>
      </div>
    </>
  );
}
